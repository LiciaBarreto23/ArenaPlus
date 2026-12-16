// Épico 4 — Operação da Arena (funcionário): reserva e cadastro no balcão (US11, US12), gerenciar aluguéis (US13),
// check-in/check-out (US14), bloqueio de horários (US15) e ocorrências (US16). Sempre restrito à arena do funcionário.
const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('node:crypto');
const db = require('./db');
const { exigirAuth, exigirPerfil, enviarLinkSenha } = require('./auth');
const { rotaAgenda } = require('./admin');
const { validarHorario, OCUPAM, TIPOS_OCORRENCIA } = require('./reservas');
const { notificarReserva } = require('./notificacoes');
const antesDe = (r) => `${r.inicio.slice(8, 10)}/${r.inicio.slice(5, 7)}, ${r.inicio.slice(11, 16)} às ${r.fim.slice(11, 16)}`;
const { agora, horaEmMin, dataValida, emMin, somarMin } = require('./tempo');

const router = express.Router();
router.use(exigirAuth, exigirPerfil('funcionario', 'administrador'));

const arenaDe = (u) => (u.perfil === 'funcionario' ? u.arena_id : u.id);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const TOLERANCIA_CHECKIN = 30; // minutos antes do início
const dinheiro = (v) => Math.round(Number(v) * 100) / 100;
const recusar = (res, status, mensagem, erros) => res.status(status).json({ mensagem, ...(erros && { erros }) });

router.get('/agenda', rotaAgenda((u) => arenaDe(u)));

/* ---------- Clientes: busca e cadastro no balcão (US12) ---------- */
router.get('/clientes', (req, res) => {
  const q = String(req.query.q ?? '').trim();
  if (q.length < 2) return res.json({ clientes: [] });
  const dig = q.replace(/\D/g, '');
  const clientes = db.prepare(`
    SELECT id, nome, email, telefone FROM usuario
    WHERE perfil = 'usuario' AND ativo = 1 AND (nome LIKE ? OR email LIKE ? OR (? <> '' AND telefone LIKE ?))
    ORDER BY nome LIMIT 8`).all(`%${q}%`, `%${q}%`, dig, `%${dig}%`);
  res.json({ clientes });
});

router.post('/clientes', async (req, res) => {
  const b = req.body ?? {}, e = {};
  const nome = String(b.nome ?? '').trim().replace(/\s+/g, ' ');
  const email = String(b.email ?? '').trim().toLowerCase();
  const telefone = String(b.telefone ?? '').replace(/\D/g, '');
  if (nome.length < 3 || nome.length > 120) e.nome = 'Informe o nome completo do cliente.';
  if (!EMAIL_RE.test(email) || email.length > 254) e.email = 'Informe um e-mail válido.';
  if (!/^\d{10,11}$/.test(telefone)) e.telefone = 'Informe o telefone com DDD.';
  if (!e.email && db.prepare('SELECT 1 FROM usuario WHERE email = ?').get(email)) e.email = 'Já existe uma conta com este e-mail. Busque o cliente pelo nome ou e-mail.';
  if (!e.email && db.prepare('SELECT 1 FROM convite_funcionario WHERE email = ? AND usado_em IS NULL').get(email)) e.email = 'Este e-mail está convidado como funcionário.';
  if (Object.keys(e).length) return recusar(res, 400, 'Revise os campos destacados.', e);

  // Conta criada sem senha conhecida: o cliente é atendido no balcão; para usar o site precisará definir uma senha.
  const hash = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10);
  const { lastInsertRowid } = db.prepare(`
    INSERT INTO usuario (nome, email, senha_hash, telefone, perfil, criado_em) VALUES (?,?,?,?, 'usuario', ?)`)
    .run(nome, email, hash, telefone, agora());
  // E-mail de boas-vindas com link para o cliente criar a própria senha e usar o site.
  const arena = db.prepare("SELECT COALESCE(NULLIF(TRIM(nome_arena), ''), nome) AS n FROM usuario WHERE id = ?").get(arenaDe(req.usuario))?.n;
  enviarLinkSenha({ id: lastInsertRowid, nome, email }, { boasVindas: true, arena });
  res.status(201).json({ cliente: { id: lastInsertRowid, nome, email, telefone }, mensagem: 'Cliente cadastrado. Ele recebeu um e-mail para criar a senha.' });
});

/* ---------- Reserva: detalhe ---------- */
function buscar(id, arenaId) {
  return db.prepare(`
    SELECT r.*, q.nome AS quadra_nome, m.nome AS modalidade_nome, c.nome AS cliente_nome, c.email, c.telefone,
           k.checkin_em, k.checkout_em, f.nome AS criado_por_nome
    FROM reserva r
    JOIN quadra q ON q.id = r.quadra_id AND q.arena_id = ?
    JOIN modalidade m ON m.id = r.modalidade_id
    JOIN usuario c ON c.id = r.cliente_id
    LEFT JOIN usuario f ON f.id = r.criado_por
    LEFT JOIN checkin_checkout k ON k.reserva_id = r.id
    WHERE r.id = ?`).get(arenaId, Number(id));
}

function detalhe(r) {
  const agoraMin = emMin(agora());
  const ini = emMin(r.inicio), fim = emMin(r.fim);
  const aberta = ['pendente', 'confirmada'].includes(r.status);
  const ocorrencias = db.prepare(`
    SELECT o.id, o.tipo, o.descricao, o.registrada_em, u.nome AS funcionario
    FROM ocorrencia o LEFT JOIN usuario u ON u.id = o.funcionario_id WHERE o.reserva_id = ? ORDER BY o.registrada_em DESC`).all(r.id);
  return {
    id: r.id, status: r.status, origem: r.origem,
    cliente: { id: r.cliente_id, nome: r.cliente_nome, email: r.email, telefone: r.telefone },
    quadra: { id: r.quadra_id, nome: r.quadra_nome }, modalidade: { id: r.modalidade_id, nome: r.modalidade_nome },
    data: r.inicio.slice(0, 10), horaInicio: r.inicio.slice(11), horaFim: r.fim.slice(11), duracao: fim - ini,
    inicio: r.inicio, fim: r.fim, valorTotal: dinheiro(r.valor_total),
    criadoEm: r.criado_em, criadoPor: r.criado_por_nome, canceladaEm: r.cancelada_em, motivoCancelamento: r.motivo_cancelamento,
    checkinEm: r.checkin_em, checkoutEm: r.checkout_em,
    ocorrencias: ocorrencias.map((o) => ({ id: o.id, tipo: o.tipo, tipoRotulo: TIPOS_OCORRENCIA[o.tipo], descricao: o.descricao, registradaEm: o.registrada_em, funcionario: o.funcionario })),
    acoes: {
      checkin: aberta && !r.checkin_em && agoraMin >= ini - TOLERANCIA_CHECKIN && agoraMin < fim,
      checkout: r.status === 'em_andamento' && !!r.checkin_em && !r.checkout_em,
      confirmar: r.status === 'pendente',
      alterar: aberta,
      cancelar: aberta,
      naoCompareceu: !r.checkin_em && ['pendente', 'confirmada', 'concluida'].includes(r.status) && agoraMin >= ini,
      ocorrencia: r.status !== 'cancelada',
    },
  };
}

const naoEncontrada = (res) => recusar(res, 404, 'Reserva não encontrada.');
const daArena = (req) => buscar(req.params.id, arenaDe(req.usuario));

/** Lista de aluguéis do período (todas as situações, inclusive canceladas e faltas) — consulta da US13/US18. */
router.get('/reservas', (req, res) => {
  const inicio = String(req.query.inicio || agora().slice(0, 10));
  if (!dataValida(inicio)) return recusar(res, 400, 'Informe uma data inicial válida (AAAA-MM-DD).');
  const dias = Math.min(Math.max(Number(req.query.dias) || 7, 1), 42);
  const ini = `${inicio} 00:00`, fim = somarMin(ini, dias * 1440);
  const linhas = db.prepare(`
    SELECT r.id, r.cliente_id, r.quadra_id, r.modalidade_id, r.inicio, r.fim, r.valor_total, r.status, r.origem,
           r.motivo_cancelamento, q.nome AS quadra, m.nome AS modalidade, c.nome AS cliente, c.telefone, c.email,
           k.checkin_em, k.checkout_em, (SELECT COUNT(*) FROM ocorrencia o WHERE o.reserva_id = r.id) AS ocorrencias
    FROM reserva r
    JOIN quadra q ON q.id = r.quadra_id AND q.arena_id = ?
    JOIN modalidade m ON m.id = r.modalidade_id
    JOIN usuario c ON c.id = r.cliente_id
    LEFT JOIN checkin_checkout k ON k.reserva_id = r.id
    WHERE r.inicio < ? AND r.fim > ?
    ORDER BY r.inicio, q.nome`).all(arenaDe(req.usuario), fim, ini);
  res.json({
    inicio, dias,
    reservas: linhas.map((r) => ({
      id: r.id, quadraId: r.quadra_id, quadra: r.quadra, modalidadeId: r.modalidade_id, modalidade: r.modalidade,
      inicio: r.inicio, fim: r.fim, valorTotal: dinheiro(r.valor_total), status: r.status, origem: r.origem,
      motivoCancelamento: r.motivo_cancelamento, checkinEm: r.checkin_em, checkoutEm: r.checkout_em, ocorrencias: r.ocorrencias,
      cliente: { id: r.cliente_id, nome: r.cliente, telefone: r.telefone, email: r.email },
    })),
  });
});

router.get('/reservas/:id', (req, res) => {
  const r = daArena(req);
  return r ? res.json({ reserva: detalhe(r) }) : naoEncontrada(res);
});

/* ---------- Reserva no balcão (US11) ---------- */
const criar = db.transaction((b, func, arenaId) => {
  const cliente = db.prepare("SELECT id FROM usuario WHERE id = ? AND perfil = 'usuario' AND ativo = 1").get(Number(b.clienteId));
  if (!cliente) return { e: { clienteId: 'Selecione o cliente (busque pelo nome, e-mail ou telefone, ou cadastre um novo).' } };
  const v = validarHorario(b, cliente.id, 0, { arenaId, balcao: true });
  if (Object.keys(v.e).length) return v;
  const d = v.dados;
  const { lastInsertRowid } = db.prepare(`
    INSERT INTO reserva (cliente_id, quadra_id, modalidade_id, criado_por, inicio, fim, valor_total, status, origem, criado_em)
    VALUES (?,?,?,?,?,?,?, 'confirmada', 'balcao', ?)`)
    .run(cliente.id, d.quadraId, d.modalidadeId, func.id, d.inicio, d.fim, d.valor, agora());
  return { id: lastInsertRowid };
});

router.post('/reservas', (req, res) => {
  const r = criar.immediate(req.body ?? {}, req.usuario, arenaDe(req.usuario));
  if (r.e) return recusar(res, r.status || 400, r.status === 409 ? r.e.horaInicio : 'Revise os campos destacados.', r.e);
  notificarReserva('confirmacao', r.id); // e-mail: reserva feita no balcão já confirmada
  res.status(201).json({ reserva: detalhe(buscar(r.id, arenaDe(req.usuario))), mensagem: 'Reserva criada e confirmada.' });
});

/* ---------- Atualizar dados / status (US13) ---------- */
const alterar = db.transaction((atual, b, arenaId) => {
  const novo = {
    quadraId: b.quadraId ?? atual.quadra_id, modalidadeId: b.modalidadeId ?? atual.modalidade_id,
    data: b.data ?? atual.inicio.slice(0, 10), horaInicio: b.horaInicio ?? atual.inicio.slice(11),
    duracao: b.duracao ?? emMin(atual.fim) - emMin(atual.inicio),
  };
  const v = validarHorario(novo, atual.cliente_id, atual.id, { arenaId, balcao: true });
  if (Object.keys(v.e).length) return v;
  const d = v.dados;
  db.prepare('UPDATE reserva SET quadra_id = ?, modalidade_id = ?, inicio = ?, fim = ?, valor_total = ? WHERE id = ?')
    .run(d.quadraId, d.modalidadeId, d.inicio, d.fim, d.valor, atual.id);
  return {};
});

router.patch('/reservas/:id', (req, res) => {
  const atual = daArena(req);
  if (!atual) return naoEncontrada(res);
  const b = req.body ?? {}, acoes = detalhe(atual).acoes;
  const mudaDados = ['quadraId', 'modalidadeId', 'data', 'horaInicio', 'duracao'].some((k) => b[k] !== undefined);
  if (!mudaDados && b.status === undefined) return recusar(res, 400, 'Nada para atualizar.');

  if (b.status === 'confirmada' && !acoes.confirmar) return recusar(res, 409, 'Esta reserva não está aguardando confirmação.');
  if (b.status === 'nao_compareceu' && !acoes.naoCompareceu) return recusar(res, 409, 'Só dá para marcar falta depois do horário de início e sem check-in.');
  if (b.status !== undefined && !['confirmada', 'nao_compareceu'].includes(b.status))
    return recusar(res, 400, 'Status inválido. Use as ações de check-in, check-out ou cancelar.');

  if (mudaDados) {
    if (!acoes.alterar) return recusar(res, 409, 'Esta reserva não pode mais ser alterada.');
    const r = alterar.immediate(atual, b, arenaDe(req.usuario));
    if (r.e) return recusar(res, r.status || 400, r.status === 409 ? r.e.horaInicio : 'Revise os campos destacados.', r.e);
  }
  if (b.status) db.prepare('UPDATE reserva SET status = ? WHERE id = ?').run(b.status, atual.id);
  if (mudaDados) notificarReserva('alteracao', atual.id, { antes: antesDe(atual), pelaArena: true });
  else if (b.status === 'confirmada') notificarReserva('confirmacao', atual.id);
  const msg = mudaDados ? 'Reserva atualizada.' : b.status === 'confirmada' ? 'Reserva confirmada.' : 'Falta registrada.';
  res.json({ reserva: detalhe(daArena(req)), mensagem: msg });
});

router.delete('/reservas/:id', (req, res) => {
  const atual = daArena(req);
  if (!atual) return naoEncontrada(res);
  if (!detalhe(atual).acoes.cancelar) return recusar(res, 409, 'Esta reserva não pode mais ser cancelada.');
  const motivo = String(req.body?.motivo ?? '').trim().slice(0, 200);
  db.prepare("UPDATE reserva SET status = 'cancelada', cancelada_em = ?, motivo_cancelamento = ? WHERE id = ?")
    .run(agora(), `Cancelada pela arena${motivo ? `: ${motivo}` : ''}`, atual.id);
  notificarReserva('cancelamento', atual.id);
  res.json({ reserva: detalhe(daArena(req)), mensagem: 'Reserva cancelada. O horário ficou livre.' });
});

/* ---------- Check-in / check-out (US14) ---------- */
router.post('/reservas/:id/checkin', (req, res) => {
  const atual = daArena(req);
  if (!atual) return naoEncontrada(res);
  if (!detalhe(atual).acoes.checkin)
    return recusar(res, 409, `O check-in é liberado a partir de ${TOLERANCIA_CHECKIN} minutos antes do início, até o fim do horário, para reservas confirmadas ou a confirmar.`);
  db.transaction(() => {
    db.prepare('INSERT INTO checkin_checkout (reserva_id, funcionario_id, checkin_em) VALUES (?,?,?)').run(atual.id, req.usuario.id, agora());
    db.prepare("UPDATE reserva SET status = 'em_andamento' WHERE id = ?").run(atual.id);
  })();
  notificarReserva('inicio', atual.id); // e-mail: a partida começou
  res.json({ reserva: detalhe(daArena(req)), mensagem: 'Check-in registrado. Bom jogo!' });
});

router.post('/reservas/:id/checkout', (req, res) => {
  const atual = daArena(req);
  if (!atual) return naoEncontrada(res);
  if (!detalhe(atual).acoes.checkout) return recusar(res, 409, 'Esta reserva não está em andamento.');
  db.transaction(() => {
    db.prepare('UPDATE checkin_checkout SET checkout_em = ? WHERE reserva_id = ?').run(agora(), atual.id);
    db.prepare("UPDATE reserva SET status = 'concluida' WHERE id = ?").run(atual.id);
  })();
  res.json({ reserva: detalhe(daArena(req)), mensagem: 'Check-out registrado. Quadra liberada.' });
});

/* ---------- Ocorrências (US16) ---------- */
router.post('/reservas/:id/ocorrencias', (req, res) => {
  const atual = daArena(req);
  if (!atual) return naoEncontrada(res);
  const tipo = String(req.body?.tipo ?? ''), descricao = String(req.body?.descricao ?? '').trim();
  const e = {};
  if (!TIPOS_OCORRENCIA[tipo]) e.tipo = 'Escolha o tipo da ocorrência.';
  if (descricao.length < 5 || descricao.length > 500) e.descricao = 'Descreva o que aconteceu (5 a 500 caracteres).';
  if (Object.keys(e).length) return recusar(res, 400, 'Revise os campos destacados.', e);
  if (!detalhe(atual).acoes.ocorrencia) return recusar(res, 409, 'Não é possível registrar ocorrência numa reserva cancelada.');
  db.prepare('INSERT INTO ocorrencia (reserva_id, funcionario_id, tipo, descricao, registrada_em) VALUES (?,?,?,?,?)')
    .run(atual.id, req.usuario.id, tipo, descricao, agora());
  notificarReserva('ocorrencia', atual.id, { tipo, descricao });
  res.status(201).json({ reserva: detalhe(daArena(req)), mensagem: 'Ocorrência registrada.' });
});

/* ---------- Bloqueio de horários (US15) ---------- */
const MOTIVOS_BLOQUEIO = ['manutencao', 'evento', 'outro'];

router.post('/bloqueios', (req, res) => {
  const b = req.body ?? {}, e = {};
  const arenaId = arenaDe(req.usuario);
  const quadra = db.prepare('SELECT * FROM quadra WHERE id = ? AND arena_id = ?').get(Number(b.quadraId), arenaId);
  if (!quadra) e.quadraId = 'Selecione a quadra.';
  const data = String(b.data ?? '');
  if (!dataValida(data)) e.data = 'Informe a data.';
  else if (data < agora().slice(0, 10)) e.data = 'Escolha uma data a partir de hoje.';
  const ini = horaEmMin(b.horaInicio), fimMin = b.horaFim === '00:00' ? 1440 : horaEmMin(b.horaFim);
  if (Number.isNaN(ini) || ini % 60) e.horaInicio = 'Informe o início em hora cheia.';
  if (Number.isNaN(fimMin) || fimMin % 60) e.horaFim = 'Informe o fim em hora cheia.';
  else if (!e.horaInicio && fimMin <= ini) e.horaFim = 'O fim deve ser depois do início.';
  if (!MOTIVOS_BLOQUEIO.includes(b.motivo)) e.motivo = 'Escolha o motivo.';
  const descricao = String(b.descricao ?? '').trim().slice(0, 200) || null;
  if (b.motivo === 'outro' && !descricao) e.descricao = 'Descreva o motivo do bloqueio.';
  if (Object.keys(e).length) return recusar(res, 400, 'Revise os campos destacados.', e);

  const inicio = somarMin(`${data} 00:00`, ini), fim = somarMin(`${data} 00:00`, fimMin);
  if (fim <= agora()) return recusar(res, 400, 'Revise os campos destacados.', { horaFim: 'Este período já passou.' });

  const resultado = db.transaction(() => {
    const reservas = db.prepare(`SELECT COUNT(*) n FROM reserva WHERE quadra_id = ? AND status IN ${OCUPAM} AND inicio < ? AND fim > ?`).get(quadra.id, fim, inicio).n;
    if (reservas) return { erro: `Há ${reservas} reserva(s) nesse período. Altere ou cancele antes de bloquear.` };
    if (db.prepare('SELECT 1 FROM bloqueio_horario WHERE quadra_id = ? AND inicio < ? AND fim > ?').get(quadra.id, fim, inicio))
      return { erro: 'Já existe um bloqueio que cobre parte desse período.' };
    db.prepare('INSERT INTO bloqueio_horario (quadra_id, funcionario_id, inicio, fim, motivo, descricao) VALUES (?,?,?,?,?,?)')
      .run(quadra.id, req.usuario.id, inicio, fim, b.motivo, descricao);
    return {};
  }).immediate();
  if (resultado.erro) return recusar(res, 409, resultado.erro);
  res.status(201).json({ mensagem: `Horário bloqueado na ${quadra.nome}.` });
});

router.delete('/bloqueios/:id', (req, res) => {
  const { changes } = db.prepare(`
    DELETE FROM bloqueio_horario WHERE id = ? AND quadra_id IN (SELECT id FROM quadra WHERE arena_id = ?)`)
    .run(Number(req.params.id), arenaDe(req.usuario));
  if (!changes) return recusar(res, 404, 'Bloqueio não encontrado.');
  res.json({ mensagem: 'Bloqueio removido. O horário voltou a ficar disponível.' });
});

module.exports = { router };
