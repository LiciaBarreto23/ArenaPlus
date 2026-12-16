// US18 — Reservas da arena (visão do administrador): agenda com quem reservou, só da própria arena.
const express = require('express');
const db = require('./db');
const { exigirAuth, exigirPerfil } = require('./auth');
const { agora, dataValida, somarDias } = require('./tempo');
const { diasDe, faixasDa, diaDaSemana } = require('./precos');

const router = express.Router();
router.use(exigirAuth, exigirPerfil('administrador'));

const dinheiro = (v) => Math.round(Number(v) * 100) / 100;
const modalidadesDa = db.prepare(`
  SELECT m.id, m.nome FROM quadra_modalidade qm JOIN modalidade m ON m.id = qm.modalidade_id
  WHERE qm.quadra_id = ? ORDER BY m.nome`);

/**
 * GET /api/admin/agenda?inicio=AAAA-MM-DD&dias=1..42
 * Quadras da arena (ativas, ou desativadas que tenham reserva no período), reservas que ocupam horário
 * (com dados do cliente) e bloqueios.
 */
/** Agenda de uma arena num período: usada pelo administrador (consulta) e pela equipe (operação). */
function montarAgenda(arenaId, inicio, dias) {
  const ini = `${inicio} 00:00`, fim = `${somarDias(inicio, dias)} 00:00`;

  // Reservas cujo horário já passou deixam de ficar "em aberto" (mesma regra da tela do atleta).
  db.prepare("UPDATE reserva SET status = 'concluida' WHERE status IN ('pendente','confirmada') AND fim <= ?").run(agora());

  const reservas = db.prepare(`
    SELECT r.id, r.cliente_id, r.quadra_id, r.modalidade_id, r.inicio, r.fim, r.valor_total, r.status, r.origem, r.criado_em,
           m.nome AS modalidade, c.nome AS cliente, c.telefone, c.email,
           k.checkin_em, k.checkout_em, (SELECT COUNT(*) FROM ocorrencia o WHERE o.reserva_id = r.id) AS ocorrencias
    FROM reserva r
    JOIN quadra q ON q.id = r.quadra_id AND q.arena_id = ?
    JOIN modalidade m ON m.id = r.modalidade_id
    JOIN usuario c ON c.id = r.cliente_id
    LEFT JOIN checkin_checkout k ON k.reserva_id = r.id
    WHERE r.status NOT IN ('cancelada','nao_compareceu') AND r.inicio < ? AND r.fim > ?
    ORDER BY r.inicio`).all(arenaId, fim, ini);

  const comReserva = new Set(reservas.map((r) => r.quadra_id));
  const quadras = db.prepare('SELECT * FROM quadra WHERE arena_id = ? ORDER BY nome').all(arenaId)
    .filter((q) => q.ativa || comReserva.has(q.id))
    .map((q) => ({
      id: q.id, nome: q.nome, ativa: !!q.ativa, precoHora: dinheiro(q.preco_hora),
      horaAbertura: q.hora_abertura, horaFechamento: q.hora_fechamento, modalidades: modalidadesDa.all(q.id),
      diasSemana: diasDe(q.dias_semana), avisoIndisponivel: q.aviso_indisponivel ?? '', precos: faixasDa(q.id),
    }));

  const ids = quadras.map((q) => q.id);
  const bloqueios = ids.length
    ? db.prepare(`SELECT id, quadra_id, inicio, fim, motivo, descricao FROM bloqueio_horario
                  WHERE quadra_id IN (${ids.map(() => '?').join(',')}) AND inicio < ? AND fim > ?`).all(...ids, fim, ini)
    : [];

  const { n: canceladas } = db.prepare(`
    SELECT COUNT(*) n FROM reserva r JOIN quadra q ON q.id = r.quadra_id AND q.arena_id = ?
    WHERE r.status = 'cancelada' AND r.inicio < ? AND r.fim > ?`).get(arenaId, fim, ini);

  const modalidades = [...new Map(quadras.flatMap((q) => q.modalidades).map((m) => [m.id, m])).values()]
    .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));

  return {
    agora: agora(), inicio, dias, quadras, modalidades, canceladas,
    reservas: reservas.map((r) => ({
      id: r.id, clienteId: r.cliente_id, quadraId: r.quadra_id, modalidadeId: r.modalidade_id, modalidade: r.modalidade,
      inicio: r.inicio, fim: r.fim, valorTotal: dinheiro(r.valor_total), status: r.status, origem: r.origem, criadoEm: r.criado_em,
      cliente: { nome: r.cliente, telefone: r.telefone, email: r.email },
      checkinEm: r.checkin_em, checkoutEm: r.checkout_em, ocorrencias: r.ocorrencias,
    })),
    bloqueios: bloqueios.map((b) => ({ id: b.id, quadraId: b.quadra_id, inicio: b.inicio, fim: b.fim, motivo: b.motivo, descricao: b.descricao })),
  };
}

/** GET ?inicio=AAAA-MM-DD&dias=1..42 — valida o período e devolve a agenda da arena informada. */
function rotaAgenda(arenaDe) {
  return (req, res) => {
    const inicio = String(req.query.inicio || agora().slice(0, 10));
    if (!dataValida(inicio)) return res.status(400).json({ mensagem: 'Informe uma data inicial válida (AAAA-MM-DD).' });
    const dias = Math.min(Math.max(Number(req.query.dias) || 7, 1), 42);
    res.json(montarAgenda(arenaDe(req.usuario), inicio, dias));
  };
}

router.get('/agenda', rotaAgenda((u) => u.id));

/* ---------- US17 — Dashboard administrativo ---------- */
const VALIDAS = ['pendente', 'confirmada', 'em_andamento', 'concluida'];
const PERIODOS = { '7d': 'Últimos 7 dias', '30d': 'Últimos 30 dias', mes: 'Este mês', mes_passado: 'Mês passado', '90d': 'Últimos 90 dias' };

/** Período [inicio, fim) em datas AAAA-MM-DD e o período anterior de mesmo tamanho, para comparação. */
function intervalo(chave, hoje) {
  const primeiroDoMes = (d, mais = 0) => { const [a, m] = d.split('-').map(Number); const x = new Date(Date.UTC(a, m - 1 + mais, 1)); return x.toISOString().slice(0, 10); };
  let ini, fim, ant;
  if (chave === 'mes') { ini = primeiroDoMes(hoje); fim = primeiroDoMes(hoje, 1); ant = [primeiroDoMes(hoje, -1), ini]; }
  else if (chave === 'mes_passado') { ini = primeiroDoMes(hoje, -1); fim = primeiroDoMes(hoje); ant = [primeiroDoMes(hoje, -2), ini]; }
  else {
    const n = { '7d': 7, '30d': 30, '90d': 90 }[chave];
    fim = somarDias(hoje, 1); ini = somarDias(fim, -n); ant = [somarDias(ini, -n), ini];
  }
  return { ini, fim, anterior: { ini: ant[0], fim: ant[1] } };
}

const diasEntre = (ini, fim) => { const r = []; for (let d = ini; d < fim; d = somarDias(d, 1)) r.push(d); return r; };
const minutos = (s) => { const [d, h] = s.split(' '); const [a, m, dia] = d.split('-').map(Number); const [hh, mm] = h.split(':').map(Number); return Date.UTC(a, m - 1, dia) / 60000 + hh * 60 + mm; };
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);

/** Calcula os indicadores de um período a partir das reservas e quadras da arena. */
function indicadores(reservas, quadras, ini, fim) {
  const validas = reservas.filter((r) => VALIDAS.includes(r.status));
  const canceladas = reservas.filter((r) => r.status === 'cancelada').length;
  const faltas = reservas.filter((r) => r.status === 'nao_compareceu').length;
  const faturamento = dinheiro(validas.reduce((s, r) => s + Number(r.valor_total), 0));
  const realizado = dinheiro(validas.filter((r) => ['em_andamento', 'concluida'].includes(r.status)).reduce((s, r) => s + Number(r.valor_total), 0));
  const dias = diasEntre(ini, fim);

  // Ocupação: horas reservadas ÷ horas em que as quadras ativas ficam abertas no período.
  const abertas = quadras.filter((q) => q.ativa);
  const minHora = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const horasAbertas = (q) => ((q.hora_fechamento === '00:00' ? 1440 : minHora(q.hora_fechamento)) - minHora(q.hora_abertura)) / 60;
  // Só contam os dias da semana em que cada quadra fica disponível.
  const diasAbertos = (q) => dias.filter((d) => diasDe(q.dias_semana).includes(diaDaSemana(d))).length;
  const disponiveis = abertas.reduce((s, q) => s + horasAbertas(q) * diasAbertos(q), 0);
  const duracaoH = (r) => (minutos(r.fim) - minutos(r.inicio)) / 60;
  const reservadas = validas.reduce((s, r) => s + duracaoH(r), 0);

  // Demanda por horário: cada hora coberta por uma reserva conta 1.
  const porHora = Array(24).fill(0);
  for (const r of validas) {
    const h0 = Number(r.inicio.slice(11, 13));
    for (let i = 0; i < duracaoH(r); i++) if (h0 + i < 24) porHora[h0 + i] += 1;
  }

  const porModalidade = new Map();
  for (const r of validas) {
    const x = porModalidade.get(r.modalidade_id) ?? { id: r.modalidade_id, nome: r.modalidade, reservas: 0, valor: 0 };
    x.reservas += 1; x.valor += Number(r.valor_total); porModalidade.set(r.modalidade_id, x);
  }
  // Dia da semana: total de aluguéis e média por dia (o período pode ter quantidades diferentes de cada dia).
  const NOMES_SEMANA = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
  const diaSemana = (d) => new Date(`${d}T12:00:00Z`).getUTCDay();
  const porSemana = NOMES_SEMANA.map((nome, i) => ({ dia: i, nome, reservas: 0, horas: 0, valor: 0, ocorrenciasNoPeriodo: dias.filter((d) => diaSemana(d) === i).length }));
  for (const r of validas) { const x = porSemana[diaSemana(r.inicio.slice(0, 10))]; x.reservas += 1; x.horas += duracaoH(r); x.valor += Number(r.valor_total); }

  const porDia = new Map(dias.map((d) => [d, { data: d, reservas: 0, valor: 0 }]));
  for (const r of validas) { const x = porDia.get(r.inicio.slice(0, 10)); if (x) { x.reservas += 1; x.valor += Number(r.valor_total); } }

  return {
    faturamento, realizado, reservas: validas.length, canceladas, faltas, total: reservas.length,
    ticketMedio: validas.length ? dinheiro(faturamento / validas.length) : 0,
    taxaCancelamento: pct(canceladas, reservas.length),
    ocupacao: pct(reservadas, disponiveis), horasReservadas: Math.round(reservadas), horasDisponiveis: Math.round(disponiveis),
    origem: { online: validas.filter((r) => r.origem === 'online').length, balcao: validas.filter((r) => r.origem === 'balcao').length },
    porHora,
    modalidades: [...porModalidade.values()].sort((a, b) => b.reservas - a.reservas)
      .map((m) => ({ ...m, valor: dinheiro(m.valor), pct: pct(m.reservas, validas.length) })),
    quadras: abertas.map((q) => {
      const rs = validas.filter((r) => r.quadra_id === q.id);
      const h = rs.reduce((s, r) => s + duracaoH(r), 0);
      return { id: q.id, nome: q.nome, reservas: rs.length, valor: dinheiro(rs.reduce((s, r) => s + Number(r.valor_total), 0)), ocupacao: pct(h, horasAbertas(q) * diasAbertos(q)) };
    }).sort((a, b) => b.ocupacao - a.ocupacao),
    porDia: [...porDia.values()].map((d) => ({ ...d, valor: dinheiro(d.valor) })),
    porDiaSemana: [1, 2, 3, 4, 5, 6, 0].map((i) => porSemana[i]).map((x) => ({
      dia: x.dia, nome: x.nome, reservas: x.reservas, horas: x.horas, valor: dinheiro(x.valor),
      mediaPorDia: x.ocorrenciasNoPeriodo ? Math.round((x.reservas / x.ocorrenciasNoPeriodo) * 10) / 10 : 0,
    })),
  };
}

/** Dados do dashboard de uma arena num período: usados pela tela (US17) e pela análise com IA (US21/US22). */
function dadosDashboard(arenaId, periodo) {
  const chave = PERIODOS[periodo] ? periodo : 'mes';
  const hoje = agora().slice(0, 10);
  const { ini, fim, anterior } = intervalo(chave, hoje);

  // Atualiza reservas que já passaram (mesma regra das outras telas).
  db.prepare("UPDATE reserva SET status = 'concluida' WHERE status IN ('pendente','confirmada') AND fim <= ?").run(agora());

  const buscar = (a, b) => db.prepare(`
    SELECT r.id, r.inicio, r.fim, r.valor_total, r.status, r.origem, r.quadra_id, r.modalidade_id, m.nome AS modalidade
    FROM reserva r JOIN quadra q ON q.id = r.quadra_id AND q.arena_id = ? JOIN modalidade m ON m.id = r.modalidade_id
    WHERE r.inicio >= ? AND r.inicio < ?`).all(arenaId, `${a} 00:00`, `${b} 00:00`);
  const quadras = db.prepare('SELECT * FROM quadra WHERE arena_id = ? ORDER BY nome').all(arenaId);

  const atual = indicadores(buscar(ini, fim), quadras, ini, fim);
  const ant = indicadores(buscar(anterior.ini, anterior.fim), quadras, anterior.ini, anterior.fim);
  return {
    chave, ini, fim, anterior, atual, ant,
    periodo: { chave, rotulo: PERIODOS[chave], inicio: ini, fim: somarDias(fim, -1), anterior: { inicio: anterior.ini, fim: somarDias(anterior.fim, -1) } },
  };
}

router.get('/dashboard', (req, res) => {
  const arenaId = req.usuario.id;
  const { periodo, atual, ant } = dadosDashboard(arenaId, req.query.periodo);

  // Atividades recentes da arena (independem do período).
  const atividades = db.prepare(`
    SELECT * FROM (
      SELECT 'reserva' AS tipo, r.criado_em AS quando, c.nome AS cliente, q.nome AS quadra, m.nome AS modalidade, r.origem, r.inicio
      FROM reserva r JOIN quadra q ON q.id = r.quadra_id AND q.arena_id = ? JOIN usuario c ON c.id = r.cliente_id JOIN modalidade m ON m.id = r.modalidade_id
      UNION ALL
      SELECT 'cancelamento', r.cancelada_em, c.nome, q.nome, m.nome, r.origem, r.inicio
      FROM reserva r JOIN quadra q ON q.id = r.quadra_id AND q.arena_id = ? JOIN usuario c ON c.id = r.cliente_id JOIN modalidade m ON m.id = r.modalidade_id
      WHERE r.cancelada_em IS NOT NULL
      UNION ALL
      SELECT 'checkin', k.checkin_em, c.nome, q.nome, m.nome, r.origem, r.inicio
      FROM checkin_checkout k JOIN reserva r ON r.id = k.reserva_id JOIN quadra q ON q.id = r.quadra_id AND q.arena_id = ?
      JOIN usuario c ON c.id = r.cliente_id JOIN modalidade m ON m.id = r.modalidade_id
    ) WHERE substr(quando, 1, 16) <= ? ORDER BY substr(quando, 1, 16) DESC LIMIT 8`).all(arenaId, arenaId, arenaId, agora());

  res.json({
    periodo, periodos: PERIODOS, agora: agora(), atual,
    anterior: { faturamento: ant.faturamento, reservas: ant.reservas, ocupacao: ant.ocupacao, taxaCancelamento: ant.taxaCancelamento },
    atividades: atividades.map((a) => ({ tipo: a.tipo, quando: a.quando.slice(0, 16), cliente: a.cliente, quadra: a.quadra, modalidade: a.modalidade, origem: a.origem, inicio: a.inicio })),
  });
});

// Funcionários da arena: convidar por e-mail, listar, ativar/inativar e cancelar convite
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

router.get('/funcionarios', (req, res) => {
  const contas = db.prepare(`
    SELECT u.id, u.nome, u.email, u.telefone, u.ativo, u.criado_em, c.criado_em AS convidado_em
    FROM usuario u LEFT JOIN convite_funcionario c ON c.usuario_id = u.id
    WHERE u.perfil = 'funcionario' AND u.arena_id = ?`).all(req.usuario.id);
  const convites = db.prepare(`
    SELECT id, email, criado_em FROM convite_funcionario WHERE arena_id = ? AND usado_em IS NULL`).all(req.usuario.id);

  const funcionarios = [
    ...contas.map((u) => ({
      tipo: 'conta', id: u.id, nome: u.nome, email: u.email, telefone: u.telefone,
      status: u.ativo ? 'ativo' : 'inativo', convidadoEm: u.convidado_em, cadastradoEm: u.criado_em,
    })),
    ...convites.map((c) => ({ tipo: 'convite', id: c.id, nome: null, email: c.email, telefone: null, status: 'pendente', convidadoEm: c.criado_em })),
  ].sort((a, b) => (a.nome ?? a.email).localeCompare(b.nome ?? b.email, 'pt-BR', { sensitivity: 'base' }));
  res.json({ funcionarios });
});

router.post('/funcionarios', (req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const erro = (status, msg) => res.status(status).json({ mensagem: 'Revise os campos destacados.', erros: { email: msg } });
  if (!EMAIL_RE.test(email) || email.length > 254) return erro(400, 'Informe um e-mail válido.');

  if (db.prepare('SELECT 1 FROM usuario WHERE email = ?').get(email))
    return erro(409, 'Este e-mail já tem uma conta no Arena+. Use outro e-mail para o funcionário.');
  const existente = db.prepare('SELECT arena_id FROM convite_funcionario WHERE email = ?').get(email);
  if (existente) return erro(409, existente.arena_id === req.usuario.id
    ? 'Este e-mail já foi convidado e está aguardando o cadastro.'
    : 'Este e-mail já foi convidado por outra arena.');

  db.prepare('INSERT INTO convite_funcionario (arena_id, email, criado_em) VALUES (?, ?, ?)').run(req.usuario.id, email, agora());
  res.status(201).json({ mensagem: 'Convite criado. Agora o funcionário pode se cadastrar com este e-mail.' });
});

router.patch('/funcionarios/:id/status', (req, res) => {
  if (typeof req.body?.ativo !== 'boolean') return res.status(400).json({ mensagem: 'Informe se o funcionário fica ativo (true/false).' });
  const { changes } = db.prepare("UPDATE usuario SET ativo = ? WHERE id = ? AND perfil = 'funcionario' AND arena_id = ?")
    .run(req.body.ativo ? 1 : 0, Number(req.params.id), req.usuario.id);
  if (!changes) return res.status(404).json({ mensagem: 'Funcionário não encontrado.' });
  // Inativo não entra mais: o login recusa a conta e a sessão aberta cai na próxima requisição.
  res.json({ mensagem: req.body.ativo ? 'Funcionário ativado.' : 'Funcionário inativado. Ele não consegue mais entrar no sistema.' });
});

/** Editar dados do funcionário (US20). E-mail é o login: precisa continuar único. */
router.put('/funcionarios/:id', (req, res) => {
  const f = db.prepare("SELECT id FROM usuario WHERE id = ? AND perfil = 'funcionario' AND arena_id = ?").get(Number(req.params.id), req.usuario.id);
  if (!f) return res.status(404).json({ mensagem: 'Funcionário não encontrado.' });
  const b = req.body ?? {}, e = {};
  const nome = String(b.nome ?? '').trim().replace(/\s+/g, ' ');
  const email = String(b.email ?? '').trim().toLowerCase();
  const telefone = String(b.telefone ?? '').replace(/\D/g, '');
  if (nome.length < 3 || nome.length > 120) e.nome = 'Informe o nome completo.';
  if (!EMAIL_RE.test(email) || email.length > 254) e.email = 'Informe um e-mail válido.';
  else if (db.prepare('SELECT 1 FROM usuario WHERE email = ? AND id <> ?').get(email, f.id)
        || db.prepare('SELECT 1 FROM convite_funcionario WHERE email = ? AND usado_em IS NULL').get(email))
    e.email = 'Este e-mail já está em uso no Arena+.';
  if (!/^\d{10,11}$/.test(telefone)) e.telefone = 'Informe o telefone com DDD.';
  if (Object.keys(e).length) return res.status(400).json({ mensagem: 'Revise os campos destacados.', erros: e });
  db.prepare('UPDATE usuario SET nome = ?, email = ?, telefone = ? WHERE id = ?').run(nome, email, telefone, f.id);
  res.json({ mensagem: 'Dados do funcionário atualizados.' });
});

/** Corrigir o e-mail de um convite que ainda não foi usado. */
router.put('/convites/:id', (req, res) => {
  const c = db.prepare('SELECT id FROM convite_funcionario WHERE id = ? AND arena_id = ? AND usado_em IS NULL').get(Number(req.params.id), req.usuario.id);
  if (!c) return res.status(404).json({ mensagem: 'Convite não encontrado.' });
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const erro = (status, msg) => res.status(status).json({ mensagem: 'Revise os campos destacados.', erros: { email: msg } });
  if (!EMAIL_RE.test(email) || email.length > 254) return erro(400, 'Informe um e-mail válido.');
  if (db.prepare('SELECT 1 FROM usuario WHERE email = ?').get(email)) return erro(409, 'Este e-mail já tem uma conta no Arena+.');
  if (db.prepare('SELECT 1 FROM convite_funcionario WHERE email = ? AND id <> ?').get(email, c.id)) return erro(409, 'Este e-mail já foi convidado.');
  db.prepare('UPDATE convite_funcionario SET email = ? WHERE id = ?').run(email, c.id);
  res.json({ mensagem: 'E-mail do convite corrigido.' });
});

router.delete('/convites/:id', (req, res) => {
  const { changes } = db.prepare('DELETE FROM convite_funcionario WHERE id = ? AND arena_id = ? AND usado_em IS NULL')
    .run(Number(req.params.id), req.usuario.id);
  if (!changes) return res.status(404).json({ mensagem: 'Convite não encontrado.' });
  res.status(204).end();
});

module.exports = { router, rotaAgenda, dadosDashboard, PERIODOS };
