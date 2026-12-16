/* US17 — Dashboard administrativo: aluguéis, valores movimentados, modalidades, horários de pico e cancelamentos. */
(async () => {
  const { h, ico, api, moeda, toast, iniciar } = window.Arena;
  if (!(await iniciar({ perfil: 'administrador', pagina: 'dashboard' }))) return;

  const $ = (s) => document.querySelector(s);
  const num = (n) => Number(n).toLocaleString('pt-BR');
  const moedaCurta = (v) => (v >= 10000 ? `R$ ${(v / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil` : moeda(v).replace(/,00$/, ''));
  const dataBr = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
  const SEM = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
  const semana = (d) => SEM[new Date(`${d}T12:00:00Z`).getUTCDay()];
  const alugueis = (n) => `${num(n)} ${n === 1 ? 'aluguel' : 'aluguéis'}`;
  /** Passo "redondo" para as linhas de grade (1, 2, 5, 10, 20, 50…), com cerca de 4 linhas. */
  const passoBonito = (max) => { if (max <= 4) return 1; const bruto = max / 4, mag = 10 ** Math.floor(Math.log10(bruto)), f = bruto / mag; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * mag; };

  /* ---------- Tooltip (hover e foco) ---------- */
  const tip = $('#tip');
  const mostrarDica = (el) => {
    tip.replaceChildren(...el.dataset.dica.split('\n').map((l, i) => (i ? h('span', {}, l) : h('b', {}, l))));
    tip.hidden = false;
    const r = el.getBoundingClientRect(), t = tip.getBoundingClientRect();
    tip.style.left = `${Math.min(window.innerWidth - t.width - 8, Math.max(8, r.left + r.width / 2 - t.width / 2))}px`;
    tip.style.top = `${Math.max(8, r.top - t.height - 8)}px`;
  };
  document.addEventListener('mouseover', (e) => { const el = e.target.closest('[data-dica]'); if (el) mostrarDica(el); else tip.hidden = true; });
  document.addEventListener('focusin', (e) => { const el = e.target.closest('[data-dica]'); if (el) mostrarDica(el); });
  document.addEventListener('focusout', () => { tip.hidden = true; });
  window.addEventListener('scroll', () => { tip.hidden = true; }, { passive: true });

  /* ---------- Variação em relação ao período anterior ---------- */
  function delta(el, atual, anterior, { tipo = 'pct', melhorMenor = false } = {}) {
    let v, txt;
    if (tipo === 'pct') {
      if (!anterior) { el.textContent = atual ? 'novo' : ''; el.className = 'delta neutro'; el.title = ''; return; }
      v = ((atual - anterior) / anterior) * 100; txt = `${v > 0 ? '+' : ''}${v.toFixed(1).replace('.', ',')}%`;
    } else if (tipo === 'pp') { v = atual - anterior; txt = `${v > 0 ? '+' : ''}${v.toFixed(1).replace('.', ',')} p.p.`; }
    else { v = atual - anterior; txt = `${v > 0 ? '+' : ''}${num(v)}`; }
    const bom = v === 0 ? null : (v > 0) !== melhorMenor;
    el.className = `delta ${bom === null ? 'neutro' : bom ? 'bom' : 'ruim'}`;
    el.replaceChildren(v === 0 ? '' : h('span', { 'aria-hidden': 'true' }, v > 0 ? '▲ ' : '▼ '), txt);
    el.title = 'Comparado ao período anterior de mesmo tamanho';
  }

  /* ---------- Gráfico de colunas (uma série) ---------- */
  function colunas(box, itens, { rotulo, valor, dica }) {
    const max = Math.max(1, ...itens.map(valor));
    const maiorValor = Math.max(...itens.map(valor));
    const ehDestaque = (it) => maiorValor > 0 && valor(it) === maiorValor; // empates: todos destacados
    // Rótulos do eixo X espaçados conforme a largura disponível (evita sobreposição no celular).
    const largura = box.clientWidth || 600;
    const rotuloACada = Math.max(1, Math.ceil(itens.length / Math.max(1, Math.floor((largura - 56) / 46))));
    const passo = passoBonito(max);
    const topo = Math.ceil(max / passo) * passo;
    const linhas = [];
    for (let v = topo; v >= 0; v -= passo) linhas.push(h('div', { class: 'grade-linha', style: `bottom:${(v / topo) * 100}%` }, h('span', {}, box.dataset.moeda ? moedaCurta(v) : num(v))));
    box.replaceChildren(
      h('div', { class: 'area-plot' }, linhas,
        h('div', { class: 'colunas' }, itens.map((it, i) => h('div', {
          class: `coluna ${ehDestaque(it) ? 'pico' : ''}`, tabindex: valor(it) ? 0 : -1, 'data-dica': dica(it),
          'aria-label': dica(it).replace('\n', ': '),
        }, h('span', { class: 'coluna-barra', style: `height:${(valor(it) / topo) * 100}%` }),
        ehDestaque(it) && h('span', { class: 'rotulo-pico', style: `bottom:${(valor(it) / topo) * 100}%` }, box.dataset.moeda ? moedaCurta(valor(it)) : num(valor(it))))))),
      h('div', { class: 'eixo-x' }, itens.map((it, i) => h('span', {}, i % rotuloACada === 0 ? rotulo(it) : ''))));
  }

  function tabela(box, cab, linhas) {
    box.replaceChildren(h('table', { class: 'tabela tabela-mini' },
      h('thead', {}, h('tr', {}, cab.map((c, i) => h('th', { class: i ? 'num' : null }, c)))),
      h('tbody', {}, linhas.map((l) => h('tr', {}, l.map((c, i) => h('td', { class: i ? 'num' : null }, c)))))));
  }

  /* ---------- Barras horizontais ---------- */
  function barrasH(box, itens, { nome, valor, texto, sub, vazio }) {
    if (!itens.length) { box.replaceChildren(h('p', { class: 'vazio-hoje' }, vazio)); return; }
    const max = Math.max(1, ...itens.map(valor));
    box.replaceChildren(...itens.map((it) => h('div', { class: 'barra-h', tabindex: 0, 'data-dica': `${nome(it)}\n${sub(it)}` },
      h('div', { class: 'barra-h-linha' }, h('span', {}, nome(it)), h('b', {}, texto(it))),
      h('div', { class: 'trilho' }, h('span', { style: `width:${Math.max(valor(it) > 0 ? 2 : 0, (valor(it) / max) * 100)}%` })),
      h('small', {}, sub(it)))));
  }

  /* ---------- Carregar e desenhar ---------- */
  let dash = null; // último retorno de /api/admin/dashboard (os gráficos sugeridos pela IA usam os mesmos dados)
  async function carregar() {
    const per = $('#periodo').value || 'mes';
    $('#kpis').setAttribute('aria-busy', 'true');
    const { ok, j } = await api('GET', `/api/admin/dashboard?periodo=${per}`);
    $('#kpis').removeAttribute('aria-busy');
    if (!ok) return toast(j.mensagem || 'Não foi possível carregar o dashboard.', 'erro');
    if (!$('#periodo').options.length) {
      $('#periodo').replaceChildren(...Object.entries(j.periodos).map(([k, v]) => h('option', { value: k }, v)));
      $('#periodo').value = j.periodo.chave;
    }
    dash = j;
    iaCarregar();
    const a = j.atual, ant = j.anterior, p = j.periodo;
    $('#periodo-desc').textContent = `${dataBr(p.inicio)} a ${dataBr(p.fim)} · comparado com ${dataBr(p.anterior.inicio)} a ${dataBr(p.anterior.fim)}`;

    $('#k-fat').textContent = moedaCurta(a.faturamento);
    $('#s-fat').textContent = `${moeda(a.realizado)} já realizado`;
    delta($('#d-fat'), a.faturamento, ant.faturamento);
    $('#k-res').textContent = num(a.reservas);
    $('#s-res').textContent = `Ticket médio ${moeda(a.ticketMedio)} · ${a.origem.online} online, ${a.origem.balcao} no balcão`;
    delta($('#d-res'), a.reservas, ant.reservas, { tipo: 'abs' });
    $('#k-ocu').textContent = `${String(a.ocupacao).replace('.', ',')}%`;
    $('#s-ocu').textContent = `${num(a.horasReservadas)} de ${num(a.horasDisponiveis)} horas`;
    delta($('#d-ocu'), a.ocupacao, ant.ocupacao, { tipo: 'pp' });
    $('#k-can').textContent = `${String(a.taxaCancelamento).replace('.', ',')}%`;
    $('#s-can').textContent = `${a.canceladas} cancelada${a.canceladas === 1 ? '' : 's'} · ${a.faltas} falta${a.faltas === 1 ? '' : 's'} de ${a.total}`;
    delta($('#d-can'), a.taxaCancelamento, ant.taxaCancelamento, { tipo: 'pp', melhorMenor: true });

    // Demanda por horário: só as horas em que houve funcionamento ou reserva.
    const horas = a.porHora.map((v, hr) => ({ hr, v }));
    const usadas = horas.filter((x) => x.v > 0).map((x) => x.hr);
    const ini = Math.min(8, ...usadas), fim = Math.max(22, ...usadas);
    const janela = horas.filter((x) => x.hr >= ini && x.hr <= fim);
    const maxH = Math.max(...janela.map((x) => x.v));
    const picos = maxH > 0 ? janela.filter((x) => x.v === maxH).map((x) => `${String(x.hr).padStart(2, '0')}h`) : [];
    colunas($('#g-horas'), janela, {
      rotulo: (x) => `${String(x.hr).padStart(2, '0')}h`, valor: (x) => x.v,
      dica: (x) => `${String(x.hr).padStart(2, '0')}h – ${String(x.hr + 1).padStart(2, '0')}h\n${num(x.v)} hora${x.v === 1 ? '' : 's'} reservada${x.v === 1 ? '' : 's'}`,
    });
    $('#n-pico').textContent = picos.length ? `Pico: ${picos.join(' e ')}` : 'Sem aluguéis no período';
    tabela($('#t-g-horas'), ['Horário', 'Horas reservadas'], janela.map((x) => [`${String(x.hr).padStart(2, '0')}h`, num(x.v)]));

    barrasH($('#g-mod'), a.modalidades, {
      nome: (m) => m.nome, valor: (m) => m.reservas, texto: (m) => `${String(m.pct).replace('.', ',')}%`,
      sub: (m) => `${alugueis(m.reservas)} · ${moeda(m.valor)}`, vazio: 'Sem aluguéis no período.',
    });

    const dias = a.porDia;
    const maior = dias.reduce((m, d, i) => (d.valor > dias[m].valor ? i : m), 0);
    $('#g-dia').dataset.moeda = '1';
    colunas($('#g-dia'), dias, {
      rotulo: (d) => dataBr(d.data), valor: (d) => d.valor,
      dica: (d) => `${semana(d.data)}, ${dataBr(d.data)}\n${moeda(d.valor)} · ${alugueis(d.reservas)}`,
    });
    $('#n-dia').textContent = dias[maior]?.valor ? `Maior: ${dataBr(dias[maior].data)}` : '';
    tabela($('#t-g-dia'), ['Dia', 'Aluguéis', 'Valor'], dias.map((d) => [`${semana(d.data)}, ${dataBr(d.data)}`, num(d.reservas), moeda(d.valor)]));

    barrasH($('#g-quad'), a.quadras, {
      nome: (q) => q.nome, valor: (q) => q.ocupacao, texto: (q) => `${String(q.ocupacao).replace('.', ',')}%`,
      sub: (q) => `${alugueis(q.reservas)} · ${moeda(q.valor)}`, vazio: 'Nenhuma quadra ativa.',
    });

    const ROT = { reserva: ['cal', 'Nova reserva'], cancelamento: ['x', 'Cancelamento'], checkin: ['login', 'Check-in'] };
    $('#atividades').replaceChildren(...(j.atividades.length ? j.atividades.map((x) => h('div', { class: `atividade ${x.tipo}` },
      h('span', { class: 'atividade-ico' }, ico(ROT[x.tipo][0], 'ico p')),
      h('div', {}, h('b', {}, x.cliente), h('small', {}, `${ROT[x.tipo][1]}${x.tipo === 'reserva' && x.origem === 'balcao' ? ' no balcão' : ''} · ${x.quadra} (${x.modalidade}) · ${dataBr(x.inicio)} às ${x.inicio.slice(11, 16)}`)),
      h('span', { class: 'atividade-quando' }, quando(x.quando, j.agora))))
      : [h('p', { class: 'vazio-hoje' }, 'Nenhuma atividade ainda.')]));
  }

  function quando(t, agora) {
    const min = (s) => Date.parse(`${s.replace(' ', 'T')}:00Z`) / 60000;
    const d = Math.round(min(agora) - min(t));
    if (d < 1) return 'Agora';
    if (d < 60) return `Há ${d} min`;
    if (d < 1440) return `Há ${Math.floor(d / 60)} h`;
    return `${dataBr(t)} ${t.slice(11, 16)}`;
  }

  /* ================= US21/US22 — Análise com IA (Ollama local) ================= */
  const TIPO = { alerta: 'Alerta', oportunidade: 'Oportunidade', tendencia: 'Tendência', destaque: 'Destaque' };
  const PRIOR = { alta: 'Prioridade alta', media: 'Prioridade média', baixa: 'Prioridade baixa' };
  const hh = (n) => `${String(n).padStart(2, '0')}h`;
  const pctTxt = (v) => `${String(v).replace('.', ',')}%`;
  let iaStatusAtual = null, gerando = false;

  async function iaStatus() {
    const { ok, j } = await api('GET', '/api/admin/ia/status');
    iaStatusAtual = ok ? j : { online: false }; // usado só na mensagem de espera
  }

  async function iaCarregar() {
    if (gerando) return;
    const per = $('#periodo').value || 'mes';
    const { ok, j } = await api('GET', `/api/admin/ia/analises/ultima?periodo=${per}`);
    if (!ok) return;
    if (j.emAndamento) return iaCarregando(Date.now());
    if (j.analise) desenharAnalise(j.analise);
    else { analiseNaTela = false; $('#ia-gerar span').textContent = 'Gerar análise'; $('#ia-corpo').replaceChildren(); aplicarEstado(); }
  }

  function iaCarregando(desde) {
    const seg = () => Math.round((Date.now() - desde) / 1000);
    const txt = h('span', {}, '');
    const atualizar = () => { txt.textContent = `Analisando os dados do período… ${seg()} s`; };
    atualizar();
    const t = setInterval(atualizar, 1000);
    $('#ia-corpo').replaceChildren(h('div', { class: 'ia-carregando', role: 'status' }, h('span', { class: 'ia-giro', 'aria-hidden': 'true' }),
      h('div', {}, h('b', {}, txt), h('small', {}, iaStatusAtual?.online ? 'O modelo roda no seu computador; sem placa de vídeo pode levar 1 a 2 minutos.' : 'Gerando por regras…'))));
    return () => clearInterval(t);
  }

  async function iaGerar() {
    if (gerando) return;
    gerando = true;
    const btn = $('#ia-gerar');
    btn.disabled = true;
    const parar = iaCarregando(Date.now());
    const { ok, j } = await api('POST', '/api/admin/ia/analises', { periodo: $('#periodo').value || 'mes' });
    parar(); gerando = false; btn.disabled = false;
    if (!ok) { toast(j.mensagem || 'Não foi possível gerar a análise.', 'erro'); return iaCarregar(); }
    recolhida = false;
    desenharAnalise(j.analise);
    toast(j.analise.comIa ? 'Análise gerada pela IA.' : 'Análise gerada por regras (sem IA).', 'ok');
  }

  /* Estados da tela:
     - sem análise no período: card inicial da IA + painel do sistema;
     - com análise aberta: análise da IA; painel do sistema oculto (os dados se repetiriam), com opção de mostrar;
     - análise recolhida ("Ver menos"): volta ao card inicial da IA + painel do sistema, com "Ver análise". */
  const pagina = document.querySelector('.pagina');
  const secaoIa = $('#ia');
  let analiseNaTela = false, recolhida = false;
  const rolarAte = (el) => el.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });

  function aplicarEstado() {
    const aberta = analiseNaTela && !recolhida;
    secaoIa.classList.toggle('ia-recolhida', analiseNaTela && recolhida);
    pagina.classList.toggle('com-ia', aberta);
    if (!aberta) pagina.classList.remove('ver-sistema');
    $('#ia-ver').hidden = !(analiseNaTela && recolhida);
    const ver = pagina.classList.contains('ver-sistema');
    for (const b of document.querySelectorAll('.ia-ver-sistema')) {
      b.textContent = ver ? 'Ocultar painel do sistema' : 'Mostrar painel do sistema';
      b.setAttribute('aria-expanded', String(ver));
    }
  }
  function mostrarSistema() { pagina.classList.add('ver-sistema'); aplicarEstado(); rolarAte($('#sistema-barra')); }
  function ocultarSistema() { pagina.classList.remove('ver-sistema'); aplicarEstado(); rolarAte(secaoIa); }
  function verMenos() { recolhida = true; aplicarEstado(); rolarAte(secaoIa); $('#ia-ver').focus({ preventScroll: true }); }
  function verAnalise() { recolhida = false; aplicarEstado(); }

  function desenharAnalise(an) {
    analiseNaTela = true;
    $('#ia-gerar span').textContent = 'Gerar de novo';
    const quando = `${an.geradaEm.slice(8, 10)}/${an.geradaEm.slice(5, 7)} às ${an.geradaEm.slice(11, 16)}`;
    const meta = h('p', { class: 'ia-meta' },
      an.comIa ? h('span', { class: 'ia-tag ia' }, ico('spark', 'ico p'), 'Gerada por IA') : h('span', { class: 'ia-tag regras' }, 'Modo sem IA (regras)'),
      `${quando} · ${an.modelo}${an.duracaoMs ? ` · ${Math.max(1, Math.round(an.duracaoMs / 1000))} s` : ''} · ${an.periodo.rotulo}`,
      h('span', { class: 'ia-meta-acoes' },
        h('button', { class: 'ia-link ia-ver-sistema', type: 'button', 'aria-controls': 'kpis',
          onclick: () => (pagina.classList.contains('ver-sistema') ? ocultarSistema() : mostrarSistema()) }, 'Mostrar painel do sistema'),
        h('button', { class: 'ia-link', type: 'button', onclick: verMenos }, ico('chev-u', 'ico p'), 'Ver menos')));

    const indicadores = an.indicadores.length > 0 && h('div', { class: 'ia-bloco' },
      h('h3', { class: 'ia-sub' }, 'Indicadores em destaque'),
      h('div', { class: 'ia-inds' }, an.indicadores.map((i) => h('div', { class: 'ia-ind' },
        h('small', {}, i.nome), h('b', {}, i.textoSistema), h('p', {}, i.explicacao),
        i.confere
          ? h('span', { class: 'ia-conf ok', title: 'O valor citado pela IA é igual ao calculado pelo sistema' }, ico('check', 'ico p'), 'Confere com o sistema')
          : h('span', { class: 'ia-conf erro' }, ico('alert', 'ico p'), i.textoIa ? `A IA citou ${i.textoIa}; o valor do sistema é ${i.textoSistema}` : 'A IA não citou o valor'))))); 

    const insights = h('div', { class: 'ia-bloco' },
      h('h3', { class: 'ia-sub' }, 'O que a análise encontrou'),
      h('div', { class: 'ia-insights' }, an.insights.map((i) => h('article', { class: `insight t-${i.tipo}` },
        h('div', { class: 'insight-topo' }, h('span', { class: `insight-tipo t-${i.tipo}` }, TIPO[i.tipo]), h('span', { class: `insight-prior p-${i.prioridade}` }, PRIOR[i.prioridade])),
        h('h4', {}, i.titulo),
        h('p', {}, i.descricao),
        !!i.sugestao && h('p', { class: 'insight-sug' }, h('b', {}, 'O que fazer: '), i.sugestao),
        i.numerosNaoConferem.length > 0 && h('p', { class: 'insight-alerta' }, ico('alert', 'ico p'),
          `O texto cita ${i.numerosNaoConferem.map((n) => String(n).replace('.', ',')).join(', ')}, que não aparece nos dados do sistema. Confira antes de usar.`),
        h('details', { class: 'insight-pq' }, h('summary', {}, 'Por que?'),
          !!i.origem && h('p', {}, i.origem),
          h('table', { class: 'tabela tabela-mini' },
            h('thead', {}, h('tr', {}, h('th', {}, 'Dado usado'), h('th', { class: 'num' }, 'Valor no sistema'))),
            h('tbody', {}, i.evidencias.map((e) => h('tr', {}, h('td', {}, e.nome), h('td', { class: 'num' }, e.texto))))))))));

    const graficos = h('div', { class: 'ia-graficos' });
    const painel = h('div', { class: 'ia-bloco' },
      h('h3', { class: 'ia-sub' }, an.comIa ? 'Dashboard montado pela IA' : 'Dashboard sugerido'),
      h('p', { class: 'painel-sub' }, an.comIa ? 'A IA escolheu, entre os gráficos do sistema, os que melhor mostram as conclusões acima, em ordem de importância.' : 'Gráficos escolhidos pelas regras para este período.'),
      graficos);

    $('#ia-corpo').replaceChildren(...[
      an.aviso && h('div', { class: 'ia-aviso', role: 'note' }, ico('info', 'ico p'), an.aviso),
      meta, an.resumo && h('p', { class: 'ia-resumo' }, an.resumo), indicadores, insights, painel,
      h('div', { class: 'ia-fim' }, h('button', { class: 'btn claro sm', type: 'button', onclick: verMenos }, ico('chev-u', 'ico p'), 'Ver menos'))].filter(Boolean));
    aplicarEstado();

    // Gráficos: desenhados depois de entrar na página (as colunas usam a largura disponível).
    const outroPeriodo = dash && dash.periodo.chave !== an.periodo.chave;
    for (const g of an.painel) {
      const box = h('div');
      graficos.append(h('section', { class: `ia-graf ${['demanda_horario', 'valores_dia'].includes(g.grafico) ? 'largo' : ''}` },
        h('h4', {}, g.titulo), !!g.motivo && h('p', { class: 'painel-sub' }, g.motivo), box));
      if (dash && !outroPeriodo) desenharGrafico(g.grafico, box, dash.atual);
    }
  }

  /** Os gráficos do catálogo que a IA pode escolher (ids iguais aos de src/ia.js). */
  function desenharGrafico(tipo, box, a) {
    if (tipo === 'demanda_horario') {
      box.className = 'grafico-colunas';
      const horas = a.porHora.map((v, hr) => ({ hr, v }));
      const usadas = horas.filter((x) => x.v > 0).map((x) => x.hr);
      const ini = Math.min(8, ...usadas), fim = Math.max(22, ...usadas);
      colunas(box, horas.filter((x) => x.hr >= ini && x.hr <= fim), {
        rotulo: (x) => hh(x.hr), valor: (x) => x.v, dica: (x) => `${hh(x.hr)} – ${hh(x.hr + 1)}\n${num(x.v)} hora${x.v === 1 ? '' : 's'} reservada${x.v === 1 ? '' : 's'}`,
      });
    } else if (tipo === 'dia_semana') {
      box.className = 'grafico-colunas';
      colunas(box, a.porDiaSemana, {
        rotulo: (d) => d.nome.slice(0, 3), valor: (d) => d.mediaPorDia,
        dica: (d) => `${d.nome}\n${String(d.mediaPorDia).replace('.', ',')} aluguéis por dia · ${alugueis(d.reservas)} no período`,
      });
    } else if (tipo === 'valores_dia') {
      box.className = 'grafico-colunas finas'; box.dataset.moeda = '1';
      colunas(box, a.porDia, { rotulo: (d) => dataBr(d.data), valor: (d) => d.valor, dica: (d) => `${semana(d.data)}, ${dataBr(d.data)}\n${moeda(d.valor)} · ${alugueis(d.reservas)}` });
    } else if (tipo === 'modalidades') {
      box.className = 'barras-h';
      barrasH(box, a.modalidades, { nome: (m) => m.nome, valor: (m) => m.reservas, texto: (m) => pctTxt(m.pct), sub: (m) => `${alugueis(m.reservas)} · ${moeda(m.valor)}`, vazio: 'Sem aluguéis no período.' });
    } else if (tipo === 'ocupacao_quadra') {
      box.className = 'barras-h';
      barrasH(box, a.quadras, { nome: (q) => q.nome, valor: (q) => q.ocupacao, texto: (q) => pctTxt(q.ocupacao), sub: (q) => `${alugueis(q.reservas)} · ${moeda(q.valor)}`, vazio: 'Nenhuma quadra ativa.' });
    } else if (tipo === 'origem') {
      box.className = 'barras-h';
      const tot = a.origem.online + a.origem.balcao;
      const pc = (n) => (tot ? Math.round((n / tot) * 1000) / 10 : 0);
      barrasH(box, [{ nome: 'Online (site)', n: a.origem.online }, { nome: 'Balcão', n: a.origem.balcao }], { nome: (x) => x.nome, valor: (x) => x.n, texto: (x) => pctTxt(pc(x.n)), sub: (x) => alugueis(x.n), vazio: 'Sem aluguéis no período.' });
    } else if (tipo === 'situacao') {
      box.className = 'barras-h';
      const pc = (n) => (a.total ? Math.round((n / a.total) * 1000) / 10 : 0);
      barrasH(box, [{ nome: 'Válidos', n: a.reservas }, { nome: 'Cancelados', n: a.canceladas }, { nome: 'Não compareceu', n: a.faltas }],
        { nome: (x) => x.nome, valor: (x) => x.n, texto: (x) => pctTxt(pc(x.n)), sub: (x) => `${num(x.n)} de ${num(a.total)} reservas`, vazio: 'Sem reservas no período.' });
    }
  }

  $('#ia-gerar').addEventListener('click', iaGerar);
  $('#ia-ver').addEventListener('click', verAnalise);
  $('#sistema-ocultar').addEventListener('click', ocultarSistema);
  iaStatus();
  $('#periodo').addEventListener('change', () => { pagina.classList.remove('ver-sistema'); recolhida = false; carregar(); });
  carregar();
})();
