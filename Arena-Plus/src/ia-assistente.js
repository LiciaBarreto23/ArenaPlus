// Assistente da arena (IA): chat do administrador para perguntar sobre o que aconteceu na arena.
// Ex.: "Houve alguma ocorrência nas reservas de ontem?", "Algum cliente pediu para fazer uma confraternização?"
//
// Como funciona:
//   1. A pergunta define o período consultado ("ontem", "semana passada", "12/11", "em novembro"…). Sem período,
//      usa os últimos 30 dias e os próximos 7.
//   2. O servidor busca no banco, só da arena do administrador, as reservas, ocorrências, bloqueios e mensagens dos
//      clientes desse período e monta um texto compacto com esses DADOS.
//   3. Os dados + a conversa vão para o modelo local no Ollama, com a instrução de responder só com base neles.
//      A resposta volta em partes (streaming) para aparecer na tela enquanto é escrita.
//   4. Sem Ollama, o assistente faz uma busca simples por palavras e lista os registros encontrados.
// Nada sai do computador: o modelo roda localmente.
const express = require('express');
const db = require('./db');
const { exigirAuth, exigirPerfil } = require('./auth');
const { agora, somarDias } = require('./tempo');
const { OLLAMA_URL, OLLAMA_MODEL } = require('./ia');

const TIMEOUT_MS = Number(process.env.OLLAMA_TIMEOUT_MS) || 180000;
const LIM = { reservas: 150, ocorrencias: 80, bloqueios: 40, mensagens: 150 };

const router = express.Router();
router.use(exigirAuth, exigirPerfil('administrador'));

/* ---------- Datas ---------- */
const SEMANA = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const p2 = (n) => String(n).padStart(2, '0');
const diaSem = (d) => new Date(`${d}T12:00:00Z`).getUTCDay();
const br = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`; // AAAA-MM-DD -> DD/MM
const brHora = (t) => `${br(t)} ${t.slice(11, 16)}`;
const sem = (t) => SEMANA[diaSem(t.slice(0, 10))].slice(0, 3);
const semAcento = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Período [ini, fim) que a pergunta pede. */
function periodoDaPergunta(pergunta, hoje) {
  const q = semAcento(pergunta);
  const seg = (d) => somarDias(d, -((diaSem(d) + 6) % 7)); // segunda-feira da semana
  const mes = (d, mais = 0) => { const [a, m] = d.split('-').map(Number); const x = new Date(Date.UTC(a, m - 1 + mais, 1)); return x.toISOString().slice(0, 10); };
  const r = (ini, fim, rotulo) => ({ ini, fim, rotulo, explicito: true });

  if (/\banteontem\b/.test(q)) return r(somarDias(hoje, -2), somarDias(hoje, -1), 'anteontem');
  if (/\bontem\b/.test(q)) return r(somarDias(hoje, -1), hoje, 'ontem');
  if (/\bhoje\b/.test(q)) return r(hoje, somarDias(hoje, 1), 'hoje');
  if (/\bamanha\b/.test(q)) return r(somarDias(hoje, 1), somarDias(hoje, 2), 'amanhã');
  if (/semana passada|ultima semana/.test(q)) return r(somarDias(seg(hoje), -7), seg(hoje), 'semana passada');
  if (/proxima semana|semana que vem/.test(q)) return r(somarDias(seg(hoje), 7), somarDias(seg(hoje), 14), 'próxima semana');
  if (/(esta|nesta|essa|nessa) semana/.test(q)) return r(seg(hoje), somarDias(seg(hoje), 7), 'esta semana');
  if (/mes passado|ultimo mes/.test(q)) return r(mes(hoje, -1), mes(hoje), 'mês passado');
  if (/(este|neste|esse|nesse) mes/.test(q)) return r(mes(hoje), mes(hoje, 1), 'este mês');
  const ult = q.match(/ultimos (\d{1,3}) dias/);
  if (ult) { const n = Math.min(Number(ult[1]), 365); return r(somarDias(hoje, 1 - n), somarDias(hoje, 1), `últimos ${n} dias`); }

  // Datas escritas: "12/11", "12/11/2026", "de 10/11 a 15/11".
  const datas = [...q.matchAll(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/g)].map(([, d, m, a]) => {
    let ano = a ? Number(a.length === 2 ? `20${a}` : a) : Number(hoje.slice(0, 4));
    let iso = `${ano}-${p2(m)}-${p2(d)}`;
    if (!a && iso > somarDias(hoje, 60)) iso = `${ano - 1}-${p2(m)}-${p2(d)}`; // "12/12" em janeiro = ano passado
    return /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(iso) ? iso : null;
  }).filter(Boolean).sort();
  if (datas.length) return r(datas[0], somarDias(datas.at(-1), 1), datas.length > 1 ? `${br(datas[0])} a ${br(datas.at(-1))}` : br(datas[0]));

  // Mês pelo nome: "em novembro".
  const iMes = MESES.findIndex((m) => new RegExp(`\\b${semAcento(m)}\\b`).test(q));
  if (iMes >= 0) {
    let ano = Number(hoje.slice(0, 4));
    if (`${ano}-${p2(iMes + 1)}-01` > hoje) ano -= 1;
    const ini = `${ano}-${p2(iMes + 1)}-01`;
    return r(ini, mes(ini, 1), MESES[iMes]);
  }
  return { ini: somarDias(hoje, -30), fim: somarDias(hoje, 8), rotulo: 'últimos 30 dias e próximos 7', explicito: false };
}

/* ---------- Dados da arena no período ---------- */
const STATUS = { pendente: 'pendente', confirmada: 'confirmada', em_andamento: 'em quadra', concluida: 'concluída', cancelada: 'cancelada', nao_compareceu: 'não compareceu' };
const TIPOS_OC = { dano: 'Dano/equipamento', atraso: 'Atraso', acidente: 'Acidente/lesão', conduta: 'Conduta', outro: 'Outro' };
const BLOQ = { manutencao: 'Manutenção', evento: 'Evento', outro: 'Outro' };
const curto = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

function buscarDados(arenaId, per) {
  const ini = `${per.ini} 00:00`, fim = `${per.fim} 00:00`;
  // Reservas que passaram do horário ficam como concluídas (mesma regra das telas).
  db.prepare("UPDATE reserva SET status = 'concluida' WHERE status IN ('pendente','confirmada') AND fim <= ?").run(agora());

  const reservas = db.prepare(`
    SELECT r.id, r.inicio, r.fim, r.status, r.origem, r.valor_total, r.motivo_cancelamento, r.cancelada_em,
           q.nome AS quadra, m.nome AS modalidade, c.nome AS cliente, cp.nome AS criado_por, cp.perfil AS criado_por_perfil,
           k.checkin_em, k.checkout_em, (SELECT COUNT(*) FROM ocorrencia o WHERE o.reserva_id = r.id) AS ocorrencias
    FROM reserva r JOIN quadra q ON q.id = r.quadra_id AND q.arena_id = ?
    JOIN modalidade m ON m.id = r.modalidade_id JOIN usuario c ON c.id = r.cliente_id
    LEFT JOIN usuario cp ON cp.id = r.criado_por LEFT JOIN checkin_checkout k ON k.reserva_id = r.id
    WHERE r.inicio >= ? AND r.inicio < ? ORDER BY r.inicio`).all(arenaId, ini, fim);

  const ocorrencias = db.prepare(`
    SELECT o.id, o.tipo, o.descricao, o.registrada_em, f.nome AS funcionario,
           r.id AS reserva_id, r.inicio, q.nome AS quadra, c.nome AS cliente
    FROM ocorrencia o JOIN reserva r ON r.id = o.reserva_id JOIN quadra q ON q.id = r.quadra_id AND q.arena_id = ?
    JOIN usuario c ON c.id = r.cliente_id LEFT JOIN usuario f ON f.id = o.funcionario_id
    WHERE (o.registrada_em >= ? AND o.registrada_em < ?) OR (r.inicio >= ? AND r.inicio < ?)
    ORDER BY o.registrada_em`).all(arenaId, ini, fim, ini, fim);

  const bloqueios = db.prepare(`
    SELECT b.inicio, b.fim, b.motivo, b.descricao, q.nome AS quadra, f.nome AS funcionario
    FROM bloqueio_horario b JOIN quadra q ON q.id = b.quadra_id AND q.arena_id = ? LEFT JOIN usuario f ON f.id = b.funcionario_id
    WHERE b.inicio < ? AND b.fim > ? ORDER BY b.inicio`).all(arenaId, fim, ini);

  const mensagens = db.prepare(`
    SELECT mm.enviada_em, mm.conteudo, u.nome AS remetente, u.perfil, cli.nome AS cliente, cv.reserva_id
    FROM mensagem mm JOIN conversa cv ON cv.id = mm.conversa_id AND cv.arena_id = ?
    JOIN usuario u ON u.id = mm.remetente_id JOIN usuario cli ON cli.id = cv.cliente_id
    WHERE mm.enviada_em >= ? AND mm.enviada_em < ? ORDER BY mm.enviada_em`).all(arenaId, ini, fim);

  return { reservas, ocorrencias, bloqueios, mensagens };
}

/** Escolhe o que cabe no contexto do modelo: tudo que é exceção (ocorrência, cancelamento, falta) e as mais recentes. */
function limitarReservas(rs) {
  if (rs.length <= LIM.reservas) return rs;
  const excecao = rs.filter((r) => r.ocorrencias > 0 || ['cancelada', 'nao_compareceu'].includes(r.status));
  const resto = rs.filter((r) => !excecao.includes(r)).slice(-(LIM.reservas - Math.min(excecao.length, LIM.reservas)));
  return [...excecao.slice(-LIM.reservas), ...resto].sort((a, b) => a.inicio.localeCompare(b.inicio)).slice(-LIM.reservas);
}

function textoDados(d, per) {
  const rs = limitarReservas(d.reservas);
  const linhas = [];
  const cont = (arr, k) => arr.filter((r) => r.status === k).length;
  linhas.push(`PERÍODO CONSULTADO: ${br(per.ini)} a ${br(somarDias(per.fim, -1))} (${per.rotulo})`);
  linhas.push(`RESUMO: ${d.reservas.length} reservas (${cont(d.reservas, 'concluida')} concluídas, ${cont(d.reservas, 'cancelada')} canceladas, ` +
    `${cont(d.reservas, 'nao_compareceu')} não compareceram, ${d.reservas.filter((r) => ['pendente', 'confirmada', 'em_andamento'].includes(r.status)).length} futuras/em andamento), ` +
    `${d.ocorrencias.length} ocorrências, ${d.bloqueios.length} bloqueios, ${d.mensagens.length} mensagens.`);

  linhas.push('', `RESERVAS${rs.length < d.reservas.length ? ` (${rs.length} de ${d.reservas.length}: todas com ocorrência, cancelamento ou falta e as mais recentes)` : ''}:`);
  linhas.push('#id | dia | horário | quadra | modalidade | cliente | situação | origem | detalhes');
  for (const r of rs) {
    const det = [
      r.origem === 'balcao' && r.criado_por_perfil !== 'usuario' ? `feita no balcão por ${r.criado_por}` : null,
      r.checkin_em ? `check-in ${r.checkin_em.slice(11, 16)}` : null,
      r.checkout_em ? `check-out ${r.checkout_em.slice(11, 16)}` : null,
      r.ocorrencias ? `${r.ocorrencias} ocorrência(s)` : null,
      r.status === 'cancelada' ? `cancelada em ${brHora(r.cancelada_em || r.inicio)}${r.motivo_cancelamento ? `, motivo: ${curto(r.motivo_cancelamento, 120)}` : ''}` : null,
    ].filter(Boolean).join('; ');
    linhas.push(`#${r.id} | ${sem(r.inicio)} ${br(r.inicio)} | ${r.inicio.slice(11, 16)}–${r.fim.slice(11, 16)} | ${r.quadra} | ${r.modalidade} | ${r.cliente} | ${STATUS[r.status]} | ${r.origem === 'balcao' ? 'balcão' : 'online'} | ${det || '-'}`);
  }
  if (!rs.length) linhas.push('(nenhuma reserva no período)');

  linhas.push('', 'OCORRÊNCIAS (registradas pela equipe):');
  for (const o of d.ocorrencias.slice(-LIM.ocorrencias))
    linhas.push(`${brHora(o.registrada_em)} | reserva #${o.reserva_id} (${o.cliente}, ${o.quadra}, ${sem(o.inicio)} ${brHora(o.inicio)}) | ${TIPOS_OC[o.tipo] || o.tipo} | ${curto(o.descricao, 300)} | registrada por ${o.funcionario || 'equipe'}`);
  if (!d.ocorrencias.length) linhas.push('(nenhuma ocorrência no período)');

  linhas.push('', 'BLOQUEIOS DE HORÁRIO:');
  for (const b of d.bloqueios.slice(-LIM.bloqueios))
    linhas.push(`${brHora(b.inicio)}–${b.fim.slice(11, 16)}${b.fim.slice(0, 10) !== b.inicio.slice(0, 10) ? ` (até ${brHora(b.fim)})` : ''} | ${b.quadra} | ${BLOQ[b.motivo] || b.motivo}${b.descricao ? `: ${curto(b.descricao, 150)}` : ''} | por ${b.funcionario || 'equipe'}`);
  if (!d.bloqueios.length) linhas.push('(nenhum bloqueio no período)');

  linhas.push('', 'MENSAGENS ENTRE CLIENTES E A ARENA (chat do sistema):');
  for (const m of d.mensagens.slice(-LIM.mensagens)) {
    const quem = m.perfil === 'usuario' ? `${m.remetente} (cliente)` : `${m.remetente} (${m.perfil === 'administrador' ? 'administrador' : 'funcionário'}) para ${m.cliente}`;
    linhas.push(`${sem(m.enviada_em)} ${brHora(m.enviada_em)} | ${quem}${m.reserva_id ? ` [sobre a reserva #${m.reserva_id}]` : ''}: ${curto(m.conteudo, 300)}`);
  }
  if (!d.mensagens.length) linhas.push('(nenhuma mensagem no período)');
  return linhas.join('\n');
}

/* ---------- Busca simples (sem Ollama) ---------- */
const VAZIAS = new Set(('algum alguma alguns algumas houve teve tem quem qual quais quando como onde para pelo pela pelos pelas cliente clientes ' +
  'arena reserva reservas pediu pediram pedido fazer fez sobre ontem hoje amanha semana passada mes este esta esse essa isso aquele ' +
  'existe existem alguem algo ainda mais muito pode podem poderia gostaria queria quer querem foram sido estao esta nossa nosso dia dias').split(' '));
function buscaSimples(pergunta, d) {
  const q = semAcento(pergunta);
  const chaves = [...new Set(q.split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !VAZIAS.has(w)).map((w) => w.slice(0, Math.max(4, w.length - 2))))];
  const blocos = [];
  if (/ocorr|problema|acident|dano|atras/.test(q)) {
    blocos.push(d.ocorrencias.length
      ? `Ocorrências encontradas (${d.ocorrencias.length}):\n${d.ocorrencias.slice(0, 10).map((o) => `- ${brHora(o.registrada_em)}: ${TIPOS_OC[o.tipo] || o.tipo} na reserva #${o.reserva_id} de ${o.cliente} (${o.quadra}) — ${curto(o.descricao, 160)}`).join('\n')}`
      : 'Nenhuma ocorrência registrada no período.');
  }
  if (/cancel/.test(q)) {
    const c = d.reservas.filter((r) => r.status === 'cancelada');
    blocos.push(c.length ? `Reservas canceladas (${c.length}):\n${c.slice(0, 10).map((r) => `- #${r.id} ${br(r.inicio)} ${r.inicio.slice(11, 16)}, ${r.cliente} (${r.quadra})${r.motivo_cancelamento ? ` — ${curto(r.motivo_cancelamento, 100)}` : ''}`).join('\n')}` : 'Nenhuma reserva cancelada no período.');
  }
  if (/falt|compareceu/.test(q)) {
    const f = d.reservas.filter((r) => r.status === 'nao_compareceu');
    blocos.push(f.length ? `Clientes que não compareceram (${f.length}):\n${f.slice(0, 10).map((r) => `- #${r.id} ${br(r.inicio)} ${r.inicio.slice(11, 16)}, ${r.cliente}`).join('\n')}` : 'Nenhuma falta no período.');
  }
  const achadas = chaves.length ? d.mensagens.filter((m) => chaves.some((k) => semAcento(m.conteudo).includes(k))) : [];
  if (achadas.length) blocos.push(`Mensagens que mencionam "${chaves.join('", "')}" (${achadas.length}):\n${achadas.slice(0, 10).map((m) => `- ${brHora(m.enviada_em)}, ${m.remetente}${m.perfil === 'usuario' ? ' (cliente)' : ''}: "${curto(m.conteudo, 160)}"`).join('\n')}`);
  if (!blocos.length) {
    blocos.push(chaves.length && /mensag|pedi|solicit|perguntou|falou|disse/.test(q)
      ? `Não encontrei mensagens com "${chaves.join('", "')}" no período.`
      : `No período há ${d.reservas.length} reservas, ${d.ocorrencias.length} ocorrências, ${d.bloqueios.length} bloqueios e ${d.mensagens.length} mensagens.`);
  }
  return blocos.join('\n\n');
}

/* ---------- Chamada ao Ollama com streaming ---------- */
async function abrirStream(mensagens, think) {
  return fetch(`${OLLAMA_URL}/api/chat`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS),
    body: JSON.stringify({ model: OLLAMA_MODEL, messages: mensagens, stream: true, ...(think === false ? { think: false } : {}), options: { temperature: 0.2, num_ctx: 16384 } }),
  });
}

router.post('/', async (req, res) => {
  const historico = (Array.isArray(req.body?.mensagens) ? req.body.mensagens : [])
    .filter((m) => ['user', 'assistant'].includes(m?.role) && typeof m.content === 'string' && m.content.trim())
    .slice(-8).map((m) => ({ role: m.role, content: m.content.slice(0, 2000) }));
  const pergunta = historico.at(-1)?.role === 'user' ? historico.at(-1).content : '';
  if (!pergunta) return res.status(400).json({ mensagem: 'Escreva uma pergunta.' });

  const u = req.usuario;
  const agoraTxt = agora(), hoje = agoraTxt.slice(0, 10);
  // Pergunta de continuação ("e anteontem?") herda o período da conversa se não trouxer um novo.
  let per = periodoDaPergunta(pergunta, hoje);
  if (!per.explicito) for (const m of [...historico].reverse().slice(1)) {
    if (m.role !== 'user') continue;
    const p = periodoDaPergunta(m.content, hoje);
    if (p.explicito) { per = p; break; }
  }
  const d = buscarDados(u.id, per);
  const dados = textoDados(d, per);
  const consultado = {
    periodo: { inicio: per.ini, fim: somarDias(per.fim, -1), rotulo: per.rotulo },
    reservas: d.reservas.length, ocorrencias: d.ocorrencias.length, bloqueios: d.bloqueios.length, mensagens: d.mensagens.length,
  };

  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  const enviar = (o) => res.write(`${JSON.stringify(o)}\n`);
  enviar({ tipo: 'meta', consultado, modelo: OLLAMA_MODEL });

  const nomeArena = u.nome_arena || u.nome;
  const sistema = [
    `Você é o assistente do administrador da arena esportiva "${nomeArena}". Hoje é ${SEMANA[diaSem(hoje)]}, ${br(hoje)}/${hoje.slice(0, 4)}, ${agoraTxt.slice(11, 16)}.`,
    'Responda à pergunta usando SOMENTE os DADOS abaixo, tirados do sistema da arena (reservas, ocorrências, bloqueios e mensagens dos clientes).',
    'Regras:',
    '- Se a resposta não estiver nos dados, diga que não encontrou nada no período consultado e sugira perguntar sobre outro período.',
    '- Cite datas, horários, nomes dos clientes e o número da reserva (#id) quando ajudar.',
    '- Para pedidos feitos por mensagem, diga quem pediu, quando, o que foi pedido e se a arena já respondeu.',
    '- Português do Brasil, curto e direto. Use lista com "-" quando houver vários itens. Não invente nada.',
    '', 'DADOS:', dados,
  ].join('\n');

  const parar = new AbortController();
  res.on('close', () => parar.abort()); // o administrador fechou o chat: para de gerar
  try {
    let r = await abrirStream([{ role: 'system', content: sistema }, ...historico], false);
    if (r.status === 400 && /think/i.test(await r.clone().text())) r = await abrirStream([{ role: 'system', content: sistema }, ...historico]);
    if (!r.ok) throw new Error(r.status === 404 ? `o modelo ${OLLAMA_MODEL} não está instalado (rode: ollama pull ${OLLAMA_MODEL})` : `Ollama respondeu ${r.status}`);
    const leitor = r.body.getReader();
    const dec = new TextDecoder();
    let resto = '';
    for (;;) {
      if (parar.signal.aborted) { leitor.cancel().catch(() => {}); break; }
      const { value, done } = await leitor.read();
      if (done) break;
      resto += dec.decode(value, { stream: true });
      let i;
      while ((i = resto.indexOf('\n')) >= 0) {
        const linha = resto.slice(0, i).trim(); resto = resto.slice(i + 1);
        if (!linha) continue;
        const j = JSON.parse(linha);
        if (j.message?.content) enviar({ tipo: 'texto', t: j.message.content });
      }
    }
    enviar({ tipo: 'fim', comIa: true });
  } catch (e) {
    if (parar.signal.aborted) return;
    const motivo = /fetch failed|ECONNREFUSED|ENOTFOUND/i.test(String(e.cause?.code || e.message))
      ? 'O Ollama não está rodando'
      : e.name === 'TimeoutError' ? 'O modelo demorou demais para responder' : `A IA falhou (${e.message})`;
    enviar({ tipo: 'texto', t: `${motivo}, então fiz uma busca simples nos dados (${consultado.periodo.rotulo}):\n\n${buscaSimples(pergunta, d)}` });
    enviar({ tipo: 'fim', comIa: false });
  }
  res.end();
});

module.exports = { router, periodoDaPergunta, textoDados, buscarDados, buscaSimples };
