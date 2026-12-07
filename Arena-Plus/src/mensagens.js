// Épico 3 — Comunicação: chat cliente ↔ arena (US08) e supervisão pelo administrador (US10).
// Uma conversa por cliente e arena. Funcionários e o administrador da arena veem e respondem todas as conversas dela.
// Histórico guardado por MENSAGENS_RETENCAO_DIAS (padrão 30); depois disso as mensagens são apagadas automaticamente.
const express = require('express');
const db = require('./db');
const { exigirAuth } = require('./auth');
const { agora, emMin, somarMin } = require('./tempo');

const router = express.Router();
router.use(exigirAuth);

const RETENCAO_DIAS = Number(process.env.MENSAGENS_RETENCAO_DIAS) || 30;
const MAX_TEXTO = 1000;
const PERFIL = { administrador: 'Administrador', funcionario: 'Funcionário', usuario: 'Cliente' };

const ehCliente = (u) => u.perfil === 'usuario';
const arenaDe = (u) => (u.perfil === 'administrador' ? u.id : u.perfil === 'funcionario' ? u.arena_id : null);
const primeiroNome = (n) => String(n ?? '').trim().split(/\s+/)[0] || '';
const recusar = (res, status, mensagem, erros) => res.status(status).json({ mensagem, ...(erros && { erros }) });
const nomeArena = "COALESCE(NULLIF(TRIM(a.nome_arena), ''), a.nome)";

/* ---------- Retenção: apaga o que passou do prazo ---------- */
function limparAntigas() {
  const limite = somarMin(agora(), -RETENCAO_DIAS * 1440);
  const { changes } = db.prepare('DELETE FROM mensagem WHERE enviada_em < ?').run(limite);
  db.prepare('DELETE FROM conversa WHERE criada_em < ? AND NOT EXISTS (SELECT 1 FROM mensagem m WHERE m.conversa_id = conversa.id)').run(limite);
  return changes;
}
limparAntigas();
setInterval(limparAntigas, 60 * 60 * 1000).unref(); // de hora em hora

/** Conversa que o usuário pode ver: o cliente dono ou a equipe da arena. */
function acessivel(id, u) {
  const c = db.prepare('SELECT * FROM conversa WHERE id = ?').get(Number(id));
  if (!c) return null;
  return (ehCliente(u) ? c.cliente_id === u.id : c.arena_id === arenaDe(u)) ? c : null;
}

/** Resumo da reserva ligada à conversa (contexto do atendimento). */
function reservaDa(c) {
  if (!c.reserva_id) return null;
  const r = db.prepare(`SELECT r.id, r.inicio, r.fim, r.status, q.nome AS quadra FROM reserva r JOIN quadra q ON q.id = r.quadra_id
                        WHERE r.id = ? AND r.cliente_id = ? AND q.arena_id = ?`).get(c.reserva_id, c.cliente_id, c.arena_id);
  return r ? { id: r.id, quadra: r.quadra, inicio: r.inicio, fim: r.fim, status: r.status } : null;
}

/* ---------- Contador para o menu ---------- */
router.get('/resumo', (req, res) => {
  const u = req.usuario;
  let n;
  if (ehCliente(u)) {
    n = db.prepare(`SELECT COUNT(*) n FROM mensagem m JOIN conversa c ON c.id = m.conversa_id
                    WHERE c.cliente_id = ? AND m.remetente_id <> c.cliente_id AND m.lida = 0`).get(u.id).n;
  } else if (u.perfil === 'funcionario') {
    n = db.prepare(`SELECT COUNT(*) n FROM mensagem m JOIN conversa c ON c.id = m.conversa_id
                    WHERE c.arena_id = ? AND m.remetente_id = c.cliente_id AND m.lida = 0`).get(arenaDe(u)).n;
  } else {
    // Administrador: conversas aguardando resposta da equipe.
    n = db.prepare(`SELECT COUNT(*) n FROM conversa c WHERE c.arena_id = ?
                    AND (SELECT remetente_id FROM mensagem WHERE conversa_id = c.id ORDER BY id DESC LIMIT 1) = c.cliente_id`).get(arenaDe(u)).n;
  }
  res.json({ naoLidas: n });
});

/* ---------- Lista de conversas ---------- */
router.get('/conversas', (req, res) => {
  const u = req.usuario;
  const ultima = `(SELECT MAX(id) FROM mensagem WHERE conversa_id = c.id)`;

  if (ehCliente(u)) {
    const linhas = db.prepare(`
      SELECT c.*, ${nomeArena} AS arena_nome, m.conteudo, m.enviada_em, m.remetente_id, r.nome AS autor,
             (SELECT COUNT(*) FROM mensagem x WHERE x.conversa_id = c.id AND x.remetente_id <> c.cliente_id AND x.lida = 0) AS nao_lidas
      FROM conversa c JOIN usuario a ON a.id = c.arena_id
      LEFT JOIN mensagem m ON m.id = ${ultima} LEFT JOIN usuario r ON r.id = m.remetente_id
      WHERE c.cliente_id = ? ORDER BY c.atualizada_em DESC, c.id DESC`).all(u.id);
    return res.json({
      retencaoDias: RETENCAO_DIAS,
      conversas: linhas.map((c) => ({
        id: c.id, arena: { id: c.arena_id, nome: c.arena_nome }, naoLidas: c.nao_lidas, atualizadaEm: c.atualizada_em,
        ultima: c.conteudo == null ? null : {
          texto: c.conteudo, enviadaEm: c.enviada_em, minha: c.remetente_id === u.id,
          autor: c.remetente_id === u.id ? 'Você' : primeiroNome(c.autor),
        },
      })),
    });
  }

  // Equipe: conversas da arena que já têm mensagem.
  const arenaId = arenaDe(u);
  const linhas = db.prepare(`
    SELECT c.*, cli.nome AS cliente_nome, cli.email, cli.telefone, f.nome AS atendente,
           m.conteudo, m.enviada_em, m.remetente_id, r.nome AS autor,
           (SELECT COUNT(*) FROM mensagem x WHERE x.conversa_id = c.id AND x.remetente_id = c.cliente_id AND x.lida = 0) AS nao_lidas,
           (SELECT MIN(x.enviada_em) FROM mensagem x WHERE x.conversa_id = c.id AND x.remetente_id = c.cliente_id
              AND x.id > COALESCE((SELECT MAX(y.id) FROM mensagem y WHERE y.conversa_id = c.id AND y.remetente_id <> c.cliente_id), 0)) AS aguardando_desde
    FROM conversa c JOIN usuario cli ON cli.id = c.cliente_id
    LEFT JOIN usuario f ON f.id = c.funcionario_id
    JOIN mensagem m ON m.id = ${ultima} JOIN usuario r ON r.id = m.remetente_id
    WHERE c.arena_id = ? ORDER BY m.id DESC`).all(arenaId);

  // Indicadores da supervisão (US10): tempo médio entre a pergunta do cliente e a primeira resposta da equipe.
  const msgs = db.prepare(`SELECT m.conversa_id, m.remetente_id = c.cliente_id AS do_cliente, m.enviada_em
                           FROM mensagem m JOIN conversa c ON c.id = m.conversa_id WHERE c.arena_id = ? ORDER BY m.conversa_id, m.id`).all(arenaId);
  const esperas = [];
  let conv = null, inicioEspera = null;
  for (const m of msgs) {
    if (m.conversa_id !== conv) { conv = m.conversa_id; inicioEspera = null; }
    if (m.do_cliente) inicioEspera ??= m.enviada_em;
    else if (inicioEspera) { esperas.push(emMin(m.enviada_em) - emMin(inicioEspera)); inicioEspera = null; }
  }
  const agoraMin = emMin(agora());
  const aguardando = linhas.filter((c) => c.aguardando_desde);

  res.json({
    retencaoDias: RETENCAO_DIAS,
    indicadores: {
      conversas: linhas.length,
      aguardando: aguardando.length,
      aguardandoMais15: aguardando.filter((c) => agoraMin - emMin(c.aguardando_desde) > 15).length,
      tempoMedioRespostaMin: esperas.length ? Math.round(esperas.reduce((a, b) => a + b, 0) / esperas.length) : null,
    },
    conversas: linhas.map((c) => ({
      id: c.id, cliente: { id: c.cliente_id, nome: c.cliente_nome, email: c.email, telefone: c.telefone },
      atendente: c.atendente, naoLidas: c.nao_lidas, aguardandoDesde: c.aguardando_desde,
      ultima: { texto: c.conteudo, enviadaEm: c.enviada_em, doCliente: c.remetente_id === c.cliente_id, autor: c.autor },
    })),
  });
});

/* ---------- Cliente inicia (ou retoma) a conversa com uma arena ---------- */
router.post('/conversas', (req, res) => {
  const u = req.usuario;
  if (!ehCliente(u)) return recusar(res, 403, 'Só clientes iniciam conversas.');
  const arena = db.prepare("SELECT id FROM usuario WHERE id = ? AND perfil = 'administrador' AND ativo = 1").get(Number(req.body?.arenaId));
  if (!arena) return recusar(res, 400, 'Escolha a arena.', { arenaId: 'Escolha a arena.' });
  const t = agora();
  db.prepare('INSERT OR IGNORE INTO conversa (arena_id, cliente_id, criada_em, atualizada_em) VALUES (?,?,?,?)').run(arena.id, u.id, t, t);
  const c = db.prepare('SELECT id FROM conversa WHERE arena_id = ? AND cliente_id = ?').get(arena.id, u.id);
  // Conversa sobre uma reserva específica (só reservas do próprio cliente nessa arena).
  const reservaId = Number(req.body?.reservaId);
  if (reservaId && db.prepare('SELECT 1 FROM reserva r JOIN quadra q ON q.id = r.quadra_id WHERE r.id = ? AND r.cliente_id = ? AND q.arena_id = ?').get(reservaId, u.id, arena.id))
    db.prepare('UPDATE conversa SET reserva_id = ? WHERE id = ?').run(reservaId, c.id);
  res.status(201).json({ conversa: { id: c.id } });
});

/* ---------- Abrir a conversa ---------- */
router.get('/conversas/:id', (req, res) => {
  const u = req.usuario, c = acessivel(req.params.id, u);
  if (!c) return recusar(res, 404, 'Conversa não encontrada.');
  const cliente = ehCliente(u);

  // Quem lê marca como lidas as mensagens do outro lado. A supervisão do administrador não marca (só ao responder).
  if (cliente) db.prepare('UPDATE mensagem SET lida = 1 WHERE conversa_id = ? AND remetente_id <> ? AND lida = 0').run(c.id, c.cliente_id);
  else if (u.perfil === 'funcionario') db.prepare('UPDATE mensagem SET lida = 1 WHERE conversa_id = ? AND remetente_id = ? AND lida = 0').run(c.id, c.cliente_id);

  const msgs = db.prepare(`SELECT m.*, r.nome, r.perfil FROM mensagem m JOIN usuario r ON r.id = m.remetente_id
                           WHERE m.conversa_id = ? ORDER BY m.id`).all(c.id);
  const cab = cliente
    ? { arena: db.prepare(`SELECT ${nomeArena} AS nome FROM usuario a WHERE a.id = ?`).get(c.arena_id).nome }
    : {
      cliente: db.prepare('SELECT id, nome, email, telefone FROM usuario WHERE id = ?').get(c.cliente_id),
      reservasConcluidas: db.prepare(`SELECT COUNT(*) n FROM reserva r JOIN quadra q ON q.id = r.quadra_id
                                      WHERE r.cliente_id = ? AND q.arena_id = ? AND r.status = 'concluida'`).get(c.cliente_id, c.arena_id).n,
      atendente: c.funcionario_id ? db.prepare('SELECT nome FROM usuario WHERE id = ?').get(c.funcionario_id)?.nome : null,
    };

  res.json({
    conversa: { id: c.id, ...cab, reserva: reservaDa(c), retencaoDias: RETENCAO_DIAS },
    mensagens: msgs.map((m) => {
      const doCliente = m.remetente_id === c.cliente_id;
      return {
        id: m.id, texto: m.conteudo, enviadaEm: m.enviada_em, lida: !!m.lida,
        minha: m.remetente_id === u.id, lado: doCliente ? 'cliente' : 'arena',
        // O cliente vê o primeiro nome de quem respondeu; a equipe vê nome completo e o perfil.
        autor: cliente
          ? (doCliente ? 'Você' : primeiroNome(m.nome))
          : (doCliente ? m.nome : `${m.nome} · ${PERFIL[m.perfil] ?? ''}`),
      };
    }),
  });
});

/* ---------- Enviar mensagem ---------- */
router.post('/conversas/:id', (req, res) => {
  const u = req.usuario, c = acessivel(req.params.id, u);
  if (!c) return recusar(res, 404, 'Conversa não encontrada.');
  const texto = String(req.body?.texto ?? '').replace(/\r\n/g, '\n').trim();
  if (!texto) return recusar(res, 400, 'Escreva a mensagem.');
  if (texto.length > MAX_TEXTO) return recusar(res, 400, `A mensagem pode ter no máximo ${MAX_TEXTO} caracteres.`);
  const t = agora(), cliente = ehCliente(u);
  const { lastInsertRowid } = db.transaction(() => {
    const r = db.prepare('INSERT INTO mensagem (conversa_id, remetente_id, conteudo, enviada_em) VALUES (?,?,?,?)').run(c.id, u.id, texto, t);
    if (cliente) {
      db.prepare('UPDATE mensagem SET lida = 1 WHERE conversa_id = ? AND remetente_id <> ? AND lida = 0').run(c.id, c.cliente_id);
      db.prepare("UPDATE conversa SET atualizada_em = ?, status = 'aberta' WHERE id = ?").run(t, c.id);
    } else {
      // Quem responde passa a ser o atendente da conversa, e as mensagens do cliente ficam lidas.
      db.prepare('UPDATE mensagem SET lida = 1 WHERE conversa_id = ? AND remetente_id = ? AND lida = 0').run(c.id, c.cliente_id);
      db.prepare("UPDATE conversa SET atualizada_em = ?, funcionario_id = ?, status = 'aberta' WHERE id = ?").run(t, u.id, c.id);
    }
    return r;
  })();
  res.status(201).json({ mensagem: { id: lastInsertRowid, enviadaEm: t } });
});

module.exports = { router, limparAntigas };
