// Épico 5 — US21 (análise de dados com IA) e US22 (indicadores e insights explicáveis).
//
// Como funciona:
//   1. O sistema calcula os indicadores no banco (mesmos números do dashboard) e transforma em uma lista de
//      FATOS com id, descrição, valor e unidade. Nenhum dado pessoal de cliente entra nessa lista.
//   2. Os fatos vão para um modelo de linguagem pré-treinado rodando LOCALMENTE no Ollama. A resposta é forçada
//      a seguir um JSON Schema: resumo, indicadores em destaque, insights com evidências e os gráficos que
//      devem compor o dashboard (a IA escolhe num catálogo fixo; não inventa gráfico nem dado).
//   3. O servidor confere a resposta: cada indicador citado é comparado com o valor do sistema e cada número
//      escrito nos insights precisa existir entre os fatos. O que não confere é sinalizado na tela.
//   4. Tudo é gravado em analise_ia, indicador_dashboard e insight_ia.
//   Se o Ollama estiver desligado ou falhar, a análise é gerada por regras fixas (modo sem IA), no mesmo formato.
const express = require('express');
const db = require('./db');
const { exigirAuth, exigirPerfil } = require('./auth');
const { agora } = require('./tempo');
const { dadosDashboard, PERIODOS } = require('./admin');

const OLLAMA_URL = (process.env.OLLAMA_URL || 'http://localhost:11434').replace(/\/+$/, '');
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || 'gemma4:e4b';
const OLLAMA_TIMEOUT_MS = Number(process.env.OLLAMA_TIMEOUT_MS) || 180000; // modelos locais podem levar 1–2 min na CPU

const router = express.Router();
router.use(exigirAuth, exigirPerfil('administrador'));

/* ---------- Formatação ---------- */
const br = (n, casas = 1) => Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: casas });
const moeda = (n) => Number(n).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const hh = (h) => `${String(h).padStart(2, '0')}h`;
const slug = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
const UNIDADES = { pct: '%', brl: 'R$', qtd: 'aluguéis', horas: 'horas', hora: 'hora do dia', media: 'aluguéis por dia', pp: 'p.p.' };
function formatar(f) {
  if (f.unidade === 'pct') return `${br(f.valor)}%`;
  if (f.unidade === 'pp') return `${f.valor > 0 ? '+' : ''}${br(f.valor)} p.p.`;
  if (f.unidade === 'brl') return moeda(f.valor);
  if (f.unidade === 'hora') return hh(f.valor);
  if (f.unidade === 'horas') return `${br(f.valor, 0)} h`;
  if (f.unidade === 'media') return `${br(f.valor)} por dia`;
  return br(f.valor, 0);
}

/* ---------- Catálogo de gráficos que a IA pode escolher para o dashboard ---------- */
const GRAFICOS = {
  demanda_horario: 'Horas reservadas em cada faixa de horário (mostra picos e horários ociosos)',
  dia_semana: 'Média de aluguéis por dia da semana',
  modalidades: 'Participação de cada modalidade nos aluguéis',
  ocupacao_quadra: 'Taxa de ocupação de cada quadra',
  valores_dia: 'Valores movimentados em cada dia do período',
  origem: 'Aluguéis feitos online × no balcão',
  situacao: 'Aluguéis válidos × cancelados × faltas (não compareceu)',
};

/* ---------- 1. Fatos: os números que a IA pode usar (e contra os quais a resposta é conferida) ---------- */
function montarFatos(d) {
  const a = d.atual, ant = d.ant;
  const fatos = [];
  const add = (id, nome, valor, unidade) => fatos.push({ id, nome, valor: Math.round(Number(valor) * 100) / 100, unidade });
  const varPct = (x, y) => (y ? ((x - y) / y) * 100 : 0);

  add('faturamento', 'Valores movimentados no período', a.faturamento, 'brl');
  add('faturamento_anterior', 'Valores movimentados no período anterior', ant.faturamento, 'brl');
  if (ant.faturamento > 0) add('variacao_faturamento', 'Variação dos valores em relação ao período anterior', varPct(a.faturamento, ant.faturamento), 'pct');
  add('alugueis', 'Total de aluguéis válidos', a.reservas, 'qtd');
  add('alugueis_anterior', 'Total de aluguéis válidos no período anterior', ant.reservas, 'qtd');
  add('ticket_medio', 'Ticket médio por aluguel', a.ticketMedio, 'brl');
  add('ocupacao', 'Taxa de ocupação das quadras', a.ocupacao, 'pct');
  add('ocupacao_anterior', 'Taxa de ocupação no período anterior', ant.ocupacao, 'pct');
  add('horas_reservadas', 'Horas reservadas', a.horasReservadas, 'horas');
  add('horas_disponiveis', 'Horas de funcionamento disponíveis', a.horasDisponiveis, 'horas');
  add('taxa_cancelamento', 'Taxa de cancelamento', a.taxaCancelamento, 'pct');
  add('taxa_cancelamento_anterior', 'Taxa de cancelamento no período anterior', ant.taxaCancelamento, 'pct');
  add('cancelamentos', 'Reservas canceladas', a.canceladas, 'qtd');
  add('faltas', 'Reservas em que o cliente não compareceu', a.faltas, 'qtd');
  add('taxa_faltas', 'Taxa de faltas (não compareceu) sobre todas as reservas', a.total ? (a.faltas / a.total) * 100 : 0, 'pct');
  const validos = a.origem.online + a.origem.balcao;
  add('pct_online', 'Aluguéis feitos online', validos ? (a.origem.online / validos) * 100 : 0, 'pct');
  add('pct_balcao', 'Aluguéis feitos no balcão', validos ? (a.origem.balcao / validos) * 100 : 0, 'pct');

  // Horários: só a janela em que alguma quadra funciona ou houve reserva.
  const janela = horasDaJanela(a);
  const max = Math.max(0, ...janela.map((x) => x.v));
  const min = Math.min(...janela.map((x) => x.v));
  if (max > 0) {
    add('hora_pico', 'Horário de maior demanda (início da faixa)', janela.find((x) => x.v === max).h, 'hora');
    add('hora_menor_demanda', 'Horário de menor demanda dentro do funcionamento (início da faixa)', janela.find((x) => x.v === min).h, 'hora');
  }
  for (const x of janela) add(`horas_${hh(x.h)}`, `Horas reservadas na faixa ${hh(x.h)}–${hh(x.h + 1)}`, x.v, 'horas');

  for (const s of a.porDiaSemana) add(`semana_${slug(s.nome)}`, `Média de aluguéis por ${s.nome.toLowerCase()}`, s.mediaPorDia, 'media');
  for (const m of a.modalidades) {
    add(`modalidade_${slug(m.nome)}_pct`, `Participação de ${m.nome} nos aluguéis`, m.pct, 'pct');
    add(`modalidade_${slug(m.nome)}_valor`, `Valores movimentados por ${m.nome}`, m.valor, 'brl');
  }
  for (const q of a.quadras) {
    add(`quadra_${q.id}_ocupacao`, `Ocupação da ${q.nome}`, q.ocupacao, 'pct');
    add(`quadra_${q.id}_valor`, `Valores movimentados pela ${q.nome}`, q.valor, 'brl');
  }
  return fatos;
}

function horasDaJanela(a) {
  const horas = a.porHora.map((v, h) => ({ h, v }));
  const usadas = horas.filter((x) => x.v > 0).map((x) => x.h);
  const ini = Math.min(8, ...usadas), fim = Math.max(22, ...usadas);
  return horas.filter((x) => x.h >= ini && x.h <= fim);
}

/* ---------- 2. Prompt e JSON Schema ---------- */
function montarSchema(fatos) {
  const ids = fatos.map((f) => f.id);
  return {
    type: 'object',
    properties: {
      resumo: { type: 'string', description: '2 a 3 frases com a visão geral do período' },
      indicadores: {
        type: 'array', minItems: 3, maxItems: 4,
        items: {
          type: 'object',
          properties: {
            chave: { type: 'string', enum: ids },
            valor_citado: { type: 'number', description: 'o valor do fato, copiado exatamente' },
            explicacao: { type: 'string', description: 'por que este indicador merece destaque agora' },
          },
          required: ['chave', 'valor_citado', 'explicacao'],
        },
      },
      insights: {
        type: 'array', minItems: 3, maxItems: 6,
        items: {
          type: 'object',
          properties: {
            titulo: { type: 'string' },
            descricao: { type: 'string' },
            tipo: { type: 'string', enum: ['alerta', 'oportunidade', 'tendencia', 'destaque'] },
            prioridade: { type: 'string', enum: ['alta', 'media', 'baixa'] },
            sugestao: { type: 'string', description: 'ação prática para o administrador' },
            evidencias: { type: 'array', minItems: 1, maxItems: 4, items: { type: 'string', enum: ids } },
            origem: { type: 'string', description: 'explica, em uma frase, como os fatos levaram a esta conclusão' },
          },
          required: ['titulo', 'descricao', 'tipo', 'prioridade', 'sugestao', 'evidencias', 'origem'],
        },
      },
      painel: {
        type: 'array', minItems: 3, maxItems: 4,
        items: {
          type: 'object',
          properties: {
            grafico: { type: 'string', enum: Object.keys(GRAFICOS) },
            titulo: { type: 'string' },
            motivo: { type: 'string', description: 'o que o administrador deve observar neste gráfico' },
          },
          required: ['grafico', 'titulo', 'motivo'],
        },
      },
    },
    required: ['resumo', 'indicadores', 'insights', 'painel'],
  };
}

function montarMensagens(d, fatos, nomeArena) {
  const p = d.periodo;
  const sistema = [
    `Você é analista de dados da arena esportiva "${nomeArena}". O administrador quer entender o desempenho do período e decidir o que fazer.`,
    'Regras obrigatórias:',
    '- Use SOMENTE os FATOS fornecidos. Não faça contas novas (diferenças, somas, médias, projeções).',
    '- Ao citar um número, copie o valor exatamente como está no fato, com a unidade.',
    '- Em cada insight, liste em "evidencias" os ids dos fatos que sustentam a conclusão.',
    '- Escreva em português do Brasil, com frases curtas e objetivas. Não use emojis.',
    '- Traga sugestões práticas (ex.: promoção em horários ociosos, lembrete para reduzir faltas, foco na modalidade que mais rende).',
    '- Se os dados forem poucos (ex.: menos de 10 aluguéis), diga isso no resumo e seja cauteloso.',
    '- Para montar o dashboard, escolha no catálogo os gráficos que melhor mostram as conclusões, do mais ao menos importante.',
  ].join('\n');
  const usuario = [
    `Período analisado: ${p.rotulo} (${p.inicio} a ${p.fim}), comparado com ${p.anterior.inicio} a ${p.anterior.fim}.`,
    '',
    'FATOS (id | descrição | valor):',
    ...fatos.map((f) => `${f.id} | ${f.nome} | ${formatar(f)}`),
    '',
    'CATÁLOGO DE GRÁFICOS (id: o que mostra):',
    ...Object.entries(GRAFICOS).map(([k, v]) => `${k}: ${v}`),
    '',
    'Responda no JSON pedido: resumo; 3 a 4 indicadores em destaque; 4 a 6 insights; 3 a 4 gráficos para o painel.',
  ].join('\n');
  return [{ role: 'system', content: sistema }, { role: 'user', content: usuario }];
}

/* ---------- 3. Chamada ao Ollama ---------- */
async function chamarOllama(mensagens, schema) {
  const corpo = (think) => JSON.stringify({
    model: OLLAMA_MODEL, messages: mensagens, format: schema, stream: false,
    ...(think === false ? { think: false } : {}),
    options: { temperature: 0.2, num_ctx: 8192 },
  });
  const enviar = (think) => fetch(`${OLLAMA_URL}/api/chat`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: corpo(think), signal: AbortSignal.timeout(OLLAMA_TIMEOUT_MS),
  });
  let r = await enviar(false); // sem "modo pensamento": a resposta sai mais rápido e só com o JSON
  if (!r.ok) {
    const txt = await r.text();
    if (r.status === 400 && /think/i.test(txt)) r = await enviar(undefined); // modelo sem suporte a "think"
    else throw new Error(r.status === 404 ? `modelo "${OLLAMA_MODEL}" não está instalado (rode: ollama pull ${OLLAMA_MODEL})` : `Ollama respondeu ${r.status}: ${txt.slice(0, 200)}`);
    if (!r.ok) throw new Error(`Ollama respondeu ${r.status}: ${(await r.text()).slice(0, 200)}`);
  }
  const j = await r.json();
  try { return JSON.parse(j.message?.content ?? ''); } catch { throw new Error('a resposta do modelo não veio em JSON válido'); }
}

async function statusOllama() {
  try {
    const r = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return { online: false, url: OLLAMA_URL, modelo: OLLAMA_MODEL, modeloInstalado: false };
    const { models = [] } = await r.json();
    const nomes = models.map((m) => m.name);
    const instalado = nomes.includes(OLLAMA_MODEL) || nomes.includes(`${OLLAMA_MODEL}:latest`);
    return { online: true, url: OLLAMA_URL, modelo: OLLAMA_MODEL, modeloInstalado: instalado, modelos: nomes };
  } catch {
    return { online: false, url: OLLAMA_URL, modelo: OLLAMA_MODEL, modeloInstalado: false };
  }
}

/* ---------- 4. Conferência da resposta ---------- */
// Números escritos no texto: "R$ 22.320,00", "39,2%", "1.250", "19h", "12.5".
const RE_NUM = /\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:[.,]\d+)?/g;
function numerosDoTexto(txt) {
  return (String(txt).match(RE_NUM) || []).map((s) => {
    if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) return Number(s.replace(/\./g, '').replace(',', '.'));
    return Number(s.replace(',', '.'));
  });
}
function numerosPermitidos(fatos) {
  const ok = new Set();
  for (const f of fatos) for (const v of [f.valor, Math.abs(f.valor)]) {
    ok.add(v); ok.add(Math.round(v)); ok.add(Math.round(v * 10) / 10); ok.add(Math.trunc(v));
    if (f.unidade === 'hora') ok.add(v + 1); // "19h às 20h"
  }
  for (let i = 0; i <= 31; i++) ok.add(i); // horários, dias do mês e quantidades pequenas
  return ok;
}
const confere = (a, b) => Math.abs(a - b) <= Math.max(0.11, Math.abs(b) * 0.005);

function conferir(bruto, fatos) {
  const porId = new Map(fatos.map((f) => [f.id, f]));
  const permitidos = numerosPermitidos(fatos);
  const naoConferem = (...txts) => [...new Set(txts.flatMap(numerosDoTexto))].filter((n) => ![...permitidos].some((p) => confere(n, p)));
  const texto = (s, max = 600) => String(s ?? '').trim().slice(0, max);

  const indicadores = (Array.isArray(bruto.indicadores) ? bruto.indicadores : [])
    .filter((i, k, arr) => porId.has(i?.chave) && arr.findIndex((x) => x?.chave === i.chave) === k).slice(0, 4)
    .map((i) => {
      const f = porId.get(i.chave);
      const valorIa = Number.isFinite(Number(i.valor_citado)) ? Number(i.valor_citado) : null;
      return { chave: f.id, nome: f.nome, valorSistema: f.valor, valorIa, unidade: f.unidade, explicacao: texto(i.explicacao, 400), confere: valorIa !== null && confere(valorIa, f.valor) };
    });

  const TIPOS = ['alerta', 'oportunidade', 'tendencia', 'destaque'], PRIOR = ['alta', 'media', 'baixa'];
  const insights = (Array.isArray(bruto.insights) ? bruto.insights : []).slice(0, 6)
    .map((i) => {
      const evid = [...new Set((Array.isArray(i?.evidencias) ? i.evidencias : []).filter((e) => porId.has(e)))].slice(0, 4);
      const nc = naoConferem(i?.titulo, i?.descricao, i?.sugestao);
      return {
        titulo: texto(i?.titulo, 120), descricao: texto(i?.descricao), sugestao: texto(i?.sugestao, 400),
        tipo: TIPOS.includes(i?.tipo) ? i.tipo : 'destaque', prioridade: PRIOR.includes(i?.prioridade) ? i.prioridade : 'media',
        evidencias: evid, origem: texto(i?.origem, 400), numerosNaoConferem: nc,
      };
    })
    .filter((i) => i.titulo && i.descricao && i.evidencias.length); // sem evidência não entra (US22)

  const painel = (Array.isArray(bruto.painel) ? bruto.painel : [])
    .filter((g, k, arr) => GRAFICOS[g?.grafico] && arr.findIndex((x) => x?.grafico === g.grafico) === k).slice(0, 4)
    .map((g) => ({ grafico: g.grafico, titulo: texto(g.titulo, 80) || GRAFICOS[g.grafico], motivo: texto(g.motivo, 300) }));

  if (!insights.length) throw new Error('o modelo não devolveu nenhum insight com evidências válidas');
  return { resumo: texto(bruto.resumo, 800), indicadores, insights, painel: painel.length >= 2 ? painel : painelPadrao(fatos) };
}

/* ---------- 5. Modo sem IA: mesmas análises por regras fixas ---------- */
function painelPadrao(fatos) {
  const v = (id) => fatos.find((f) => f.id === id)?.valor ?? 0;
  return [
    { grafico: 'demanda_horario', titulo: 'Quando a arena é mais procurada', motivo: 'Mostra os horários de pico e os horários vazios.' },
    { grafico: 'dia_semana', titulo: 'Movimento por dia da semana', motivo: 'Ajuda a planejar equipe e promoções por dia.' },
    v('taxa_cancelamento') >= 10 || v('taxa_faltas') >= 5
      ? { grafico: 'situacao', titulo: 'Cancelamentos e faltas', motivo: 'A perda por cancelamentos e faltas está alta no período.' }
      : { grafico: 'modalidades', titulo: 'Modalidades mais procuradas', motivo: 'Mostra onde está a maior parte da demanda.' },
    { grafico: 'ocupacao_quadra', titulo: 'Ocupação por quadra', motivo: 'Compara o uso de cada quadra.' },
  ];
}

function analisePorRegras(fatos) {
  const f = (id) => fatos.find((x) => x.id === id);
  const v = (id) => f(id)?.valor ?? 0;
  const t = (id) => (f(id) ? formatar(f(id)) : '');
  const ins = [];
  const semana = fatos.filter((x) => x.id.startsWith('semana_'));
  const quadras = fatos.filter((x) => /^quadra_\d+_ocupacao$/.test(x.id));
  const modalidades = fatos.filter((x) => /^modalidade_.+_pct$/.test(x.id)).sort((a, b) => b.valor - a.valor);

  if (v('alugueis') === 0) {
    return {
      resumo: 'Não houve aluguéis válidos no período, então não há padrões para analisar. Escolha um período maior ou aguarde novas reservas.',
      indicadores: [], painel: painelPadrao(fatos),
      insights: [{ titulo: 'Sem dados suficientes', descricao: 'O período não tem aluguéis válidos.', tipo: 'alerta', prioridade: 'alta', sugestao: 'Selecione "Últimos 30 dias" ou "Mês passado".', evidencias: ['alugueis'], origem: 'O total de aluguéis válidos do período é zero.' }],
    };
  }
  if (f('hora_pico')) {
    const pico = f('hora_pico').valor;
    ins.push({ titulo: `Pico de demanda às ${hh(pico)}`, descricao: `A faixa das ${hh(pico)} concentra ${t(`horas_${hh(pico)}`)} reservadas, a maior do período.`, tipo: 'destaque', prioridade: 'media', sugestao: 'Garanta equipe e quadras liberadas nesse horário e evite bloqueios de manutenção nele.', evidencias: ['hora_pico', `horas_${hh(pico)}`], origem: 'Comparação das horas reservadas em cada faixa de horário.' });
    const fraca = f('hora_menor_demanda').valor;
    ins.push({ titulo: `Horário ocioso às ${hh(fraca)}`, descricao: `A faixa das ${hh(fraca)} teve só ${t(`horas_${hh(fraca)}`)} reservadas.`, tipo: 'oportunidade', prioridade: 'media', sugestao: 'Teste um preço promocional ou pacotes para escolinhas e grupos nesse horário.', evidencias: ['hora_menor_demanda', `horas_${hh(fraca)}`], origem: 'Menor valor entre as faixas dentro do horário de funcionamento.' });
  }
  if (semana.length) {
    const ord = [...semana].sort((a, b) => b.valor - a.valor);
    ins.push({ titulo: `${ord[0].nome.replace('Média de aluguéis por ', '').replace(/^./, (c) => c.toUpperCase())} é o dia mais forte`, descricao: `Média de ${formatar(ord[0])}, contra ${formatar(ord.at(-1))} no dia mais fraco (${ord.at(-1).nome.replace('Média de aluguéis por ', '')}).`, tipo: 'tendencia', prioridade: 'baixa', sugestao: 'Use o dia mais fraco para eventos, torneios internos ou manutenção programada.', evidencias: [ord[0].id, ord.at(-1).id], origem: 'Média de aluguéis por dia da semana no período.' });
  }
  if (v('taxa_cancelamento') >= 10) ins.push({ titulo: 'Cancelamentos acima de 10%', descricao: `A taxa de cancelamento foi ${t('taxa_cancelamento')} (${t('cancelamentos')} reservas), contra ${t('taxa_cancelamento_anterior')} no período anterior.`, tipo: 'alerta', prioridade: 'alta', sugestao: 'Reforce a regra das 12 horas e envie lembrete na véspera da reserva.', evidencias: ['taxa_cancelamento', 'cancelamentos', 'taxa_cancelamento_anterior'], origem: 'Canceladas divididas pelo total de reservas do período.' });
  if (v('faltas') > 0 && v('taxa_faltas') >= 3) ins.push({ titulo: 'Clientes que não comparecem', descricao: `${t('faltas')} reservas terminaram sem comparecimento (${t('taxa_faltas')} do total).`, tipo: 'alerta', prioridade: v('taxa_faltas') >= 8 ? 'alta' : 'media', sugestao: 'Peça confirmação de presença e considere sinal para reservas em horário de pico.', evidencias: ['faltas', 'taxa_faltas'], origem: 'Reservas com status "não compareceu" sobre o total.' });
  if (modalidades.length) ins.push({ titulo: `${modalidades[0].nome.replace('Participação de ', '').replace(' nos aluguéis', '')} lidera a procura`, descricao: `Responde por ${formatar(modalidades[0])} dos aluguéis.`, tipo: 'destaque', prioridade: 'baixa', sugestao: 'Priorize essa modalidade na divulgação e na manutenção das quadras que a oferecem.', evidencias: [modalidades[0].id], origem: 'Participação de cada modalidade no total de aluguéis válidos.' });
  if (quadras.length > 1) {
    const q = [...quadras].sort((a, b) => a.valor - b.valor)[0];
    ins.push({ titulo: `${q.nome.replace('Ocupação da ', '')} está subutilizada`, descricao: `Ocupação de ${formatar(q)}, a menor entre as quadras.`, tipo: 'oportunidade', prioridade: 'media', sugestao: 'Ofereça essa quadra primeiro quando a mais procurada estiver lotada.', evidencias: [q.id], origem: 'Horas reservadas sobre horas de funcionamento de cada quadra.' });
  } else if (v('ocupacao') < 50) {
    ins.push({ titulo: 'Ocupação abaixo da metade', descricao: `As quadras ficaram ocupadas ${t('ocupacao')} do tempo de funcionamento.`, tipo: 'oportunidade', prioridade: 'media', sugestao: 'Há espaço para crescer: promova os horários ociosos.', evidencias: ['ocupacao', 'horas_reservadas', 'horas_disponiveis'], origem: 'Horas reservadas divididas pelas horas disponíveis.' });
  }
  if (v('faturamento_anterior') > 0) ins.push({ titulo: v('variacao_faturamento') >= 0 ? 'Receita em alta' : 'Receita em queda', descricao: `Os valores movimentados foram ${t('faturamento')}, variação de ${t('variacao_faturamento')} em relação ao período anterior (${t('faturamento_anterior')}).`, tipo: 'tendencia', prioridade: v('variacao_faturamento') < -10 ? 'alta' : 'baixa', sugestao: v('variacao_faturamento') >= 0 ? 'Mantenha as ações atuais e acompanhe se o crescimento se sustenta.' : 'Investigue se a queda vem de menos aluguéis ou de mais cancelamentos.', evidencias: ['faturamento', 'faturamento_anterior', 'variacao_faturamento'], origem: 'Comparação com o período anterior de mesmo tamanho.' });

  const ordemP = { alta: 0, media: 1, baixa: 2 };
  return {
    resumo: `No período, a arena teve ${t('alugueis')} ${v('alugueis') === 1 ? 'aluguel válido' : 'aluguéis válidos'}, movimentou ${t('faturamento')} e ficou com ocupação de ${t('ocupacao')}. A taxa de cancelamento foi ${t('taxa_cancelamento')}.` +
      (v('alugueis') < 10 ? ' Há poucos dados no período, então trate as conclusões com cautela.' : ''),
    indicadores: ['faturamento', 'ocupacao', 'taxa_cancelamento', 'ticket_medio'].map((id) => ({
      chave: id, valor_citado: v(id),
      explicacao: { faturamento: 'Mostra o resultado financeiro do período.', ocupacao: 'Indica quanto do tempo de funcionamento foi vendido.', taxa_cancelamento: 'Cancelamentos liberam horários em cima da hora e reduzem a receita.', ticket_medio: 'Ajuda a avaliar preço e duração média dos aluguéis.' }[id],
    })),
    insights: ins.sort((a, b) => ordemP[a.prioridade] - ordemP[b.prioridade]).slice(0, 6),
    painel: painelPadrao(fatos),
  };
}

/* ---------- 6. Gerar, gravar e ler ---------- */
const emAndamento = new Set(); // uma análise por vez por arena

async function gerarAnalise(usuario, periodo) {
  const d = dadosDashboard(usuario.id, periodo);
  const fatos = montarFatos(d);
  const nomeArena = usuario.nome_arena || usuario.nome;
  const inicio = Date.now();
  let bruto, status = 'concluida', modelo = OLLAMA_MODEL, aviso = null;

  if (d.atual.reservas + d.atual.canceladas + d.atual.faltas === 0) {
    bruto = analisePorRegras(fatos); status = 'regras'; modelo = 'regras (sem dados para a IA)';
    aviso = 'Não há reservas no período; a análise com IA não foi feita.';
  } else {
    try {
      bruto = await chamarOllama(montarMensagens(d, fatos, nomeArena), montarSchema(fatos));
    } catch (e) {
      bruto = analisePorRegras(fatos); status = 'regras'; modelo = 'regras (sem IA)';
      aviso = /fetch failed|ECONNREFUSED|ENOTFOUND/i.test(String(e.cause?.code || e.message))
        ? `O Ollama não está rodando em ${OLLAMA_URL}. Abra o Ollama e gere de novo para usar a IA.`
        : e.name === 'TimeoutError' ? `O modelo demorou mais de ${Math.round(OLLAMA_TIMEOUT_MS / 1000)} s para responder.` : `A IA falhou: ${e.message}.`;
    }
  }

  let r;
  try { r = conferir(bruto, fatos); } catch (e) {
    r = conferir(analisePorRegras(fatos), fatos); status = 'regras'; modelo = 'regras (sem IA)';
    aviso = `A resposta da IA foi descartada: ${e.message}.`;
  }
  const geradaEm = agora(), duracaoMs = Date.now() - inicio;
  const porId = new Map(fatos.map((f) => [f.id, f]));

  const id = db.transaction(() => {
    const { lastInsertRowid: analiseId } = db.prepare(`
      INSERT INTO analise_ia (solicitada_por, tipo, periodo_inicio, periodo_fim, modelo_ia, dados_entrada, resultado, status, gerada_em)
      VALUES (?, 'dashboard', ?, ?, ?, ?, ?, ?, ?)`).run(usuario.id, d.periodo.inicio, d.periodo.fim, modelo,
      JSON.stringify({ periodo: d.periodo, fatos }),
      JSON.stringify({ resumo: r.resumo, painel: r.painel, aviso, duracaoMs, respostaModelo: status === 'concluida' ? bruto : null }),
      status, geradaEm);
    const insInd = db.prepare(`INSERT INTO indicador_dashboard (analise_id, chave, nome, valor_sistema, valor_ia, unidade, periodo_inicio, periodo_fim, explicacao, atualizado_em)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    const idInd = new Map();
    for (const i of r.indicadores) {
      idInd.set(i.chave, insInd.run(analiseId, i.chave, i.nome, i.valorSistema, i.valorIa, i.unidade, d.periodo.inicio, d.periodo.fim, i.explicacao, geradaEm).lastInsertRowid);
    }
    const insIns = db.prepare(`INSERT INTO insight_ia (analise_id, indicador_id, titulo, descricao, tipo, prioridade, sugestao, evidencias, explicacao_origem, criado_em)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    for (const i of r.insights) {
      const ligado = i.evidencias.find((e) => idInd.has(e));
      const evid = i.evidencias.map((e) => ({ chave: e, nome: porId.get(e).nome, valor: porId.get(e).valor, unidade: porId.get(e).unidade }));
      insIns.run(analiseId, ligado ? idInd.get(ligado) : null, i.titulo, i.descricao, i.tipo, i.prioridade, i.sugestao,
        JSON.stringify({ fatos: evid, numerosNaoConferem: i.numerosNaoConferem }), i.origem, geradaEm);
    }
    return analiseId;
  })();
  return lerAnalise(id, usuario.id);
}

function lerAnalise(id, usuarioId) {
  const a = db.prepare('SELECT * FROM analise_ia WHERE id = ? AND solicitada_por = ?').get(id, usuarioId);
  if (!a) return null;
  const res = JSON.parse(a.resultado || '{}');
  const entrada = JSON.parse(a.dados_entrada);
  const fmt = (valor, unidade) => formatar({ valor, unidade });
  return {
    id: a.id, geradaEm: a.gerada_em, modelo: a.modelo_ia, status: a.status, comIa: a.status === 'concluida',
    aviso: res.aviso ?? null, duracaoMs: res.duracaoMs ?? null, periodo: entrada.periodo, resumo: res.resumo, painel: res.painel,
    indicadores: db.prepare('SELECT * FROM indicador_dashboard WHERE analise_id = ? ORDER BY id').all(a.id).map((i) => ({
      chave: i.chave, nome: i.nome, unidade: UNIDADES[i.unidade] ?? i.unidade, valorSistema: i.valor_sistema, valorIa: i.valor_ia,
      textoSistema: fmt(i.valor_sistema, i.unidade), textoIa: i.valor_ia === null ? null : fmt(i.valor_ia, i.unidade),
      confere: i.valor_ia !== null && confere(i.valor_ia, i.valor_sistema), explicacao: i.explicacao,
    })),
    insights: db.prepare('SELECT * FROM insight_ia WHERE analise_id = ? ORDER BY id').all(a.id).map((i) => {
      const ev = JSON.parse(i.evidencias);
      return {
        id: i.id, titulo: i.titulo, descricao: i.descricao, tipo: i.tipo, prioridade: i.prioridade, sugestao: i.sugestao,
        origem: i.explicacao_origem, numerosNaoConferem: ev.numerosNaoConferem ?? [],
        evidencias: ev.fatos.map((f) => ({ ...f, texto: fmt(f.valor, f.unidade) })),
      };
    }),
  };
}

/* ---------- Rotas: /api/admin/ia ---------- */
router.get('/status', async (_req, res) => res.json(await statusOllama()));

// Última análise da arena para o período (a tela mostra sem precisar gerar de novo).
router.get('/analises/ultima', (req, res) => {
  const d = dadosDashboard(req.usuario.id, req.query.periodo);
  const a = db.prepare(`SELECT id FROM analise_ia WHERE solicitada_por = ? AND periodo_inicio = ? AND periodo_fim = ?
                        ORDER BY id DESC LIMIT 1`).get(req.usuario.id, d.periodo.inicio, d.periodo.fim);
  res.json({ analise: a ? lerAnalise(a.id, req.usuario.id) : null, emAndamento: emAndamento.has(req.usuario.id) });
});

router.post('/analises', async (req, res) => {
  const periodo = PERIODOS[req.body?.periodo] ? req.body.periodo : 'mes';
  if (emAndamento.has(req.usuario.id)) return res.status(409).json({ mensagem: 'Já existe uma análise sendo gerada. Aguarde ela terminar.' });
  emAndamento.add(req.usuario.id);
  try {
    res.status(201).json({ analise: await gerarAnalise(req.usuario, periodo) });
  } catch (e) {
    console.error('Falha ao gerar análise com IA:', e);
    res.status(500).json({ mensagem: 'Não foi possível gerar a análise. Tente novamente.' });
  } finally {
    emAndamento.delete(req.usuario.id);
  }
});

module.exports = { router, montarFatos, conferir, analisePorRegras, GRAFICOS, statusOllama, OLLAMA_URL, OLLAMA_MODEL };
