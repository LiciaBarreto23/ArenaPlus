// US09 — Notificações por e-mail para o atleta sobre as suas reservas:
//   reserva_registrada (feita pelo site, aguardando confirmação de presença), confirmacao (confirmada / feita no balcão),
//   inicio (check-in: a partida começou), alteracao (novo horário/quadra), cancelamento (pelo atleta ou pela arena),
//   ocorrencia (a equipe registrou uma ocorrência) e lembrete (algumas horas antes do jogo).
// Cada envio fica registrado em notificacao_email com o resultado (enviado / falhou) e o erro, se houver.
// O envio acontece em segundo plano: a resposta da tela não espera o e-mail sair.
const db = require('./db');
const { agora, somarMin } = require('./tempo');
const { enviarEmail, montarEmail, APP_URL } = require('./email');

const LEMBRETE_HORAS = Number(process.env.LEMBRETE_HORAS_ANTES) || 24;
const SEMANA = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const TIPOS_OC = { dano: 'Dano/equipamento', atraso: 'Atraso', acidente: 'Acidente/lesão', conduta: 'Conduta', outro: 'Outro' };

const moeda = (v) => Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const dataLonga = (t) => { const d = new Date(`${t.slice(0, 10)}T12:00:00Z`); return `${SEMANA[d.getUTCDay()]}, ${d.getUTCDate()} de ${MESES[d.getUTCMonth()]}`; };
const curta = (t) => `${t.slice(8, 10)}/${t.slice(5, 7)}`;
const primeiroNome = (n) => String(n || '').trim().split(/\s+/)[0];

const buscarReserva = db.prepare(`
  SELECT r.*, c.nome AS cliente, c.email, q.nome AS quadra, m.nome AS modalidade,
         COALESCE(NULLIF(TRIM(a.nome_arena), ''), a.nome) AS arena
  FROM reserva r JOIN usuario c ON c.id = r.cliente_id JOIN quadra q ON q.id = r.quadra_id
  JOIN usuario a ON a.id = q.arena_id JOIN modalidade m ON m.id = r.modalidade_id WHERE r.id = ?`);

const detalhesDa = (r) => [
  ['Arena', r.arena], ['Quadra', r.quadra], ['Modalidade', r.modalidade],
  ['Data', dataLonga(r.inicio)], ['Horário', `${r.inicio.slice(11, 16)} às ${r.fim.slice(11, 16)}`], ['Valor', moeda(r.valor_total)],
];
const botaoReservas = { texto: 'Ver minhas reservas', url: `${APP_URL}/reservas` };

/** Conteúdo de cada tipo de e-mail. `extra` traz o que só o momento sabe (ex.: ocorrência registrada, horário anterior). */
const MODELOS = {
  reserva_registrada: (r, x) => {
    const abre = somarMin(r.inicio, -48 * 60);
    const aberta = abre <= (x.agora ?? agora());
    return {
    assunto: `Reserva registrada: ${r.quadra}, ${curta(r.inicio)} às ${r.inicio.slice(11, 16)}`,
    titulo: 'Sua reserva foi registrada',
    paragrafos: [aberta
      ? 'Recebemos a sua reserva. Para garantir o horário, confirme sua presença em Minhas reservas até o horário de início.'
      : `Recebemos a sua reserva. Para garantir o horário, confirme sua presença em Minhas reservas: a confirmação abre 48 horas antes do jogo, em ${dataLonga(abre)} às ${abre.slice(11, 16)}, e vai até o horário de início.`],
    detalhes: detalhesDa(r), botao: aberta ? { texto: 'Confirmar presença', url: `${APP_URL}/reservas` } : botaoReservas,
    observacao: 'Alterações e cancelamentos podem ser feitos com no mínimo 12 horas de antecedência.',
    };
  },
  confirmacao: (r) => ({
    assunto: `Reserva confirmada: ${r.quadra}, ${curta(r.inicio)} às ${r.inicio.slice(11, 16)}`,
    titulo: 'Sua reserva está confirmada',
    paragrafos: [r.origem === 'balcao' ? `A ${r.arena} registrou e confirmou a sua reserva.` : 'Presença confirmada. Te esperamos na quadra!'],
    detalhes: detalhesDa(r), botao: botaoReservas,
    observacao: 'Alterações e cancelamentos podem ser feitos com no mínimo 12 horas de antecedência.',
  }),
  inicio: (r) => ({
    assunto: `Sua partida começou: ${r.quadra}`,
    titulo: 'Check-in feito. Bom jogo!',
    paragrafos: [`Seu horário na ${r.quadra} começou e vai até as ${r.fim.slice(11, 16)}.`],
    detalhes: detalhesDa(r).filter(([k]) => k !== 'Valor'),
  }),
  alteracao: (r, x) => ({
    assunto: `Reserva alterada: ${r.quadra}, ${curta(r.inicio)} às ${r.inicio.slice(11, 16)}`,
    titulo: 'Sua reserva foi alterada',
    paragrafos: [x.pelaArena ? `A ${r.arena} alterou a sua reserva. Confira os novos dados:` : 'A alteração da sua reserva foi salva. Confira os novos dados:'],
    destaque: x.antes ? { titulo: 'Antes', texto: x.antes, cor: '#8a857e' } : null,
    detalhes: detalhesDa(r), botao: botaoReservas,
  }),
  cancelamento: (r) => {
    const pelaArena = /^Cancelada pela arena/.test(r.motivo_cancelamento || '');
    const motivo = (r.motivo_cancelamento || '').replace(/^Cancelada pela arena:?\s*/, '');
    return {
      assunto: `Reserva cancelada: ${r.quadra}, ${curta(r.inicio)} às ${r.inicio.slice(11, 16)}`,
      titulo: 'Sua reserva foi cancelada', cor: '#b3441b',
      paragrafos: [pelaArena ? `A ${r.arena} cancelou a sua reserva. O horário foi liberado.` : 'O cancelamento da sua reserva foi registrado. O horário foi liberado.'],
      destaque: motivo ? { titulo: 'Motivo', texto: motivo, cor: '#b3441b' } : null,
      detalhes: detalhesDa(r), botao: { texto: 'Fazer nova reserva', url: `${APP_URL}/reservas` },
      observacao: pelaArena ? 'Se tiver dúvidas, fale com a arena pelas Mensagens no sistema.' : null,
    };
  },
  ocorrencia: (r, x) => ({
    assunto: `Ocorrência registrada na sua reserva: ${r.quadra}, ${curta(r.inicio)}`,
    titulo: 'Uma ocorrência foi registrada na sua reserva',
    paragrafos: [`A equipe da ${r.arena} registrou uma ocorrência na sua reserva.`],
    destaque: { titulo: TIPOS_OC[x.tipo] || 'Ocorrência', texto: x.descricao },
    detalhes: detalhesDa(r).filter(([k]) => k !== 'Valor'),
    botao: { texto: 'Ver detalhes da reserva', url: `${APP_URL}/reservas` },
    observacao: 'Se quiser conversar sobre o ocorrido, fale com a arena pelas Mensagens no sistema.',
  }),
  lembrete: (r, x) => {
    const hoje = (x.agora ?? agora()).slice(0, 10), dia = r.inicio.slice(0, 10);
    const quando = dia === hoje ? 'hoje' : dia === somarMin(`${hoje} 12:00`, 1440).slice(0, 10) ? 'amanhã' : dataLonga(r.inicio);
    return {
      assunto: `Lembrete: sua partida é ${quando} às ${r.inicio.slice(11, 16)}`,
      titulo: `Sua partida é ${quando} às ${r.inicio.slice(11, 16)}`,
      paragrafos: [r.status === 'pendente'
        ? 'Sua presença ainda não foi confirmada. Confirme em Minhas reservas para garantir o horário.'
        : 'Chegue alguns minutos antes: o check-in é liberado 30 minutos antes do início.'],
      detalhes: detalhesDa(r),
      botao: r.status === 'pendente' ? { texto: 'Confirmar presença', url: `${APP_URL}/reservas` } : botaoReservas,
    };
  },
};

const inserir = db.prepare(`INSERT OR IGNORE INTO notificacao_email (usuario_id, reserva_id, tipo, assunto, status_envio, criada_em)
                            VALUES (?,?,?,?, 'pendente', ?)`);
const marcar = db.prepare('UPDATE notificacao_email SET status_envio = ?, tentativas = tentativas + 1, erro = ?, enviada_em = ? WHERE id = ?');

/** Registra e envia (em segundo plano) um e-mail para um usuário. Devolve false se já existia (ex.: lembrete repetido). */
function registrarEEnviar({ usuarioId, reservaId = null, tipo, para, modelo }) {
  const { html, texto } = montarEmail(modelo);
  const { changes, lastInsertRowid: id } = inserir.run(usuarioId, reservaId, tipo, modelo.assunto, agora());
  if (!changes) return false;
  setImmediate(async () => {
    try {
      await enviarEmail({ para, assunto: modelo.assunto, html, texto });
      marcar.run('enviado', null, agora(), id);
    } catch (e) {
      marcar.run('falhou', String(e.message || e).slice(0, 300), null, id);
      console.error(`[email] falha ao enviar "${modelo.assunto}" para ${para}:`, e.message);
    }
  });
  return true;
}

/** Monta (sem enviar) o e-mail de um evento da reserva. extra.agora permite simular a data de envio. */
function montarNotificacao(tipo, reservaId, extra = {}) {
  const r = buscarReserva.get(reservaId);
  if (!r || !r.email || !MODELOS[tipo]) return null;
  const m = MODELOS[tipo](r, extra);
  return { usuarioId: r.cliente_id, reservaId: r.id, tipo, para: r.email, modelo: { ...m, saudacao: `Olá, ${primeiroNome(r.cliente)}!` } };
}

/** Notifica o atleta dono da reserva. Nunca lança erro: um problema no e-mail não pode quebrar a reserva. */
function notificarReserva(tipo, reservaId, extra = {}) {
  try {
    const n = montarNotificacao(tipo, reservaId, extra);
    return n ? registrarEEnviar(n) : false;
  } catch (e) {
    console.error('[email] não foi possível preparar a notificação:', e.message);
    return false;
  }
}

/* ---------- Lembretes: verificados a cada 5 minutos ---------- */
function enviarLembretes() {
  const t = agora();
  const proximas = db.prepare(`
    SELECT r.id FROM reserva r
    WHERE r.status IN ('pendente','confirmada') AND r.inicio > ? AND r.inicio <= ?
      AND r.criado_em <= datetime(r.inicio, '-2 hours')        -- reserva de última hora não recebe lembrete
      AND NOT EXISTS (SELECT 1 FROM notificacao_email n WHERE n.reserva_id = r.id AND n.tipo = 'lembrete')`)
    .all(t, somarMin(t, LEMBRETE_HORAS * 60));
  let n = 0;
  for (const { id } of proximas) if (notificarReserva('lembrete', id)) n++;
  return n;
}
function iniciarLembretes() {
  const rodar = () => { try { enviarLembretes(); } catch (e) { console.error('[email] lembretes:', e.message); } };
  setTimeout(rodar, 5000).unref();
  setInterval(rodar, 5 * 60 * 1000).unref();
}

module.exports = { notificarReserva, montarNotificacao, registrarEEnviar, enviarLembretes, iniciarLembretes, primeiroNome, LEMBRETE_HORAS };
