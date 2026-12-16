/* Assistente da arena (IA local): botão no canto inferior direito que abre um chat do administrador com a IA.
   A IA responde com base nas reservas, ocorrências, bloqueios e mensagens dos clientes (src/ia-assistente.js). */
(() => {
  const { h, ico } = window.Arena;
  if (document.querySelector('.ia-fab')) return;

  const CHAVE = 'arena-ia-chat';
  const SUGESTOES = [
    'Houve alguma ocorrência nas reservas de ontem?',
    'Algum cliente pediu para fazer uma confraternização na arena?',
    'Quais reservas foram canceladas esta semana e por quê?',
    'Tem alguma mensagem de cliente sem resposta?',
  ];
  const ler = () => { try { return JSON.parse(sessionStorage.getItem(CHAVE)) || []; } catch { return []; } };
  const salvar = () => { try { sessionStorage.setItem(CHAVE, JSON.stringify(conversa.slice(-30))); } catch { /* sem armazenamento */ } };
  let conversa = ler(); // [{ role: 'user'|'assistant', content, consultado?, comIa? }]
  let respondendo = null; // AbortController da resposta em andamento

  /* ---------- Estrutura ---------- */
  const fab = h('button', { class: 'ia-fab', type: 'button', 'aria-label': 'Abrir assistente da arena (IA)', 'aria-expanded': 'false', 'aria-controls': 'ia-chat', title: 'Assistente da arena (IA)' }, ico('spark'));
  const lista = h('div', { class: 'ia-chat-lista', role: 'log', 'aria-live': 'polite', 'aria-label': 'Conversa com a IA' });
  const campo = h('textarea', { class: 'ia-chat-campo', rows: 1, maxlength: 1000, placeholder: 'Pergunte sobre a sua arena…', 'aria-label': 'Sua pergunta' });
  const enviarBtn = h('button', { class: 'ia-chat-enviar', type: 'submit', 'aria-label': 'Enviar pergunta' }, ico('send'));
  const form = h('form', { class: 'ia-chat-form' }, campo, enviarBtn);
  const limparBtn = h('button', { class: 'ia-chat-acao', type: 'button', title: 'Nova conversa', 'aria-label': 'Nova conversa' }, ico('trash', 'ico p'));
  const fecharBtn = h('button', { class: 'ia-chat-acao', type: 'button', 'aria-label': 'Fechar assistente' }, ico('x', 'ico p'));
  const painel = h('section', { class: 'ia-chat', id: 'ia-chat', role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'ia-chat-tit', hidden: true },
    h('header', { class: 'ia-chat-cab' },
      h('span', { class: 'ia-chat-selo', 'aria-hidden': 'true' }, ico('spark')),
      h('div', {}, h('b', { id: 'ia-chat-tit' }, 'Assistente da arena'), h('small', {}, 'IA local · Ollama')),
      limparBtn, fecharBtn),
    lista,
    h('div', { class: 'ia-chat-rodape' }, form, h('small', {}, 'A IA pode errar. Confira os detalhes nas telas de Reservas e Mensagens.')));
  document.body.append(painel, fab);
  document.documentElement.classList.add('tem-ia-fab');

  /* ---------- Abrir e fechar ---------- */
  function abrir() {
    painel.hidden = false; fab.setAttribute('aria-expanded', 'true'); fab.classList.add('aberto');
    desenhar(); campo.focus();
  }
  function fechar() {
    painel.hidden = true; fab.setAttribute('aria-expanded', 'false'); fab.classList.remove('aberto'); fab.focus();
  }
  fab.addEventListener('click', () => (painel.hidden ? abrir() : fechar()));
  fecharBtn.addEventListener('click', fechar);
  painel.addEventListener('keydown', (e) => { if (e.key === 'Escape') fechar(); });
  limparBtn.addEventListener('click', () => { respondendo?.abort(); conversa = []; salvar(); desenhar(); campo.focus(); });

  /* ---------- Texto da IA: negrito (**x**) e listas (- item / 1. item), sem HTML ---------- */
  function inline(txt) {
    return txt.split(/(\*\*[^*]+\*\*)/g).filter(Boolean).map((p) => (p.startsWith('**') && p.endsWith('**') ? h('b', {}, p.slice(2, -2)) : p));
  }
  function formatar(texto) {
    const out = [];
    let ul = null;
    for (const linha of texto.split('\n')) {
      const item = linha.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/);
      if (item) { if (!ul) { ul = h('ul'); out.push(ul); } ul.append(h('li', {}, inline(item[1]))); continue; }
      ul = null;
      if (linha.trim()) out.push(h('p', {}, inline(linha.replace(/^#+\s*/, ''))));
    }
    return out;
  }
  const dataBr = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
  function rodapeConsulta(c, comIa) {
    if (!c) return null;
    const p = c.periodo.inicio === c.periodo.fim ? dataBr(c.periodo.inicio) : `${dataBr(c.periodo.inicio)} a ${dataBr(c.periodo.fim)}`;
    const n = (v, s, pl) => `${v} ${v === 1 ? s : pl}`;
    return h('small', { class: 'ia-msg-fonte' }, comIa === false ? 'Busca simples (sem IA) · ' : '',
      `Consultei ${n(c.reservas, 'reserva', 'reservas')}, ${n(c.ocorrencias, 'ocorrência', 'ocorrências')}, ${n(c.bloqueios, 'bloqueio', 'bloqueios')} e ${n(c.mensagens, 'mensagem', 'mensagens')} · ${p}`);
  }
  function balao(m) {
    if (m.role === 'user') return h('div', { class: 'ia-msg eu' }, h('p', {}, m.content));
    return h('div', { class: 'ia-msg robo' }, h('div', { class: 'ia-msg-txt' }, formatar(m.content)), rodapeConsulta(m.consultado, m.comIa));
  }

  function desenhar() {
    if (!conversa.length) {
      lista.replaceChildren(h('div', { class: 'ia-chat-boas' },
        h('p', {}, h('b', {}, 'Pergunte o que aconteceu na arena.')),
        h('p', {}, 'Eu leio as reservas, ocorrências, bloqueios e mensagens dos clientes. Diga o período ("ontem", "semana passada", "12/11"); sem período, olho os últimos 30 dias.'),
        h('div', { class: 'ia-chat-sugestoes' }, SUGESTOES.map((s) => h('button', { type: 'button', onclick: () => perguntar(s) }, s)))));
      return;
    }
    lista.replaceChildren(...conversa.map(balao));
    lista.scrollTop = lista.scrollHeight;
  }

  /* ---------- Perguntar (resposta chega em partes) ---------- */
  async function perguntar(texto) {
    const q = texto.trim();
    if (!q || respondendo) return;
    conversa.push({ role: 'user', content: q });
    campo.value = ''; ajustarAltura();
    desenhar();

    const resp = { role: 'assistant', content: '', consultado: null, comIa: true };
    const txtEl = h('div', { class: 'ia-msg-txt' }, h('span', { class: 'ia-digitando', 'aria-label': 'A IA está pensando' }, h('i'), h('i'), h('i')));
    const el = h('div', { class: 'ia-msg robo' }, txtEl);
    lista.append(el); lista.scrollTop = lista.scrollHeight;

    respondendo = new AbortController();
    enviarBtn.disabled = true; campo.disabled = true;
    try {
      const r = await fetch('/api/admin/ia/assistente', {
        method: 'POST', credentials: 'same-origin', signal: respondendo.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mensagens: conversa.map(({ role, content }) => ({ role, content })) }),
      });
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.mensagem || 'Não foi possível falar com a IA.'); }
      const leitor = r.body.getReader(), dec = new TextDecoder();
      let resto = '';
      for (;;) {
        const { value, done } = await leitor.read();
        if (done) break;
        resto += dec.decode(value, { stream: true });
        let i;
        while ((i = resto.indexOf('\n')) >= 0) {
          const linha = resto.slice(0, i); resto = resto.slice(i + 1);
          if (!linha.trim()) continue;
          const j = JSON.parse(linha);
          if (j.tipo === 'meta') resp.consultado = j.consultado;
          else if (j.tipo === 'texto') { resp.content += j.t; txtEl.replaceChildren(...formatar(resp.content)); lista.scrollTop = lista.scrollHeight; }
          else if (j.tipo === 'fim') resp.comIa = j.comIa;
        }
      }
      if (!resp.content.trim()) resp.content = 'Não recebi resposta da IA. Tente de novo.';
    } catch (e) {
      if (e.name === 'AbortError') { el.remove(); return; }
      resp.content = e.message || 'Não foi possível falar com a IA.';
    } finally {
      respondendo = null; enviarBtn.disabled = false; campo.disabled = false;
    }
    conversa.push(resp); salvar();
    el.replaceWith(balao(resp));
    lista.scrollTop = lista.scrollHeight;
    if (!painel.hidden) campo.focus();
  }

  function ajustarAltura() { campo.style.height = 'auto'; campo.style.height = `${Math.min(campo.scrollHeight, 120)}px`; }
  campo.addEventListener('input', ajustarAltura);
  campo.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); } });
  form.addEventListener('submit', (e) => { e.preventDefault(); perguntar(campo.value); });
})();
