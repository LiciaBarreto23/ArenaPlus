// Envio de e-mails (US03 recuperação de senha, US09 notificações).
//   - Com SMTP configurado no .env (SMTP_HOST etc.), envia de verdade pelo Nodemailer.
//   - Sem SMTP, grava cada e-mail em data/emails e mostra na "caixa de saída" local: http://localhost:3000/dev/emails
//     (bom para desenvolvimento e para apresentar o sistema sem precisar de uma conta de e-mail).
const fs = require('node:fs');
const path = require('node:path');

const MODO = process.env.SMTP_HOST ? 'smtp' : 'arquivo';
const PASTA = process.env.EMAIL_PASTA || path.join(__dirname, '..', 'data', 'emails');
const APP_URL = (process.env.APP_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, '');
const REMETENTE = process.env.EMAIL_REMETENTE || process.env.SMTP_USER || 'Arena+ <nao-responda@arenaplus.local>';

let transporte = null;
function smtp() {
  if (!transporte) {
    const nodemailer = require('nodemailer'); // só é carregado quando há SMTP configurado
    const port = Number(process.env.SMTP_PORT) || 587;
    transporte = nodemailer.createTransport({
      host: process.env.SMTP_HOST, port,
      secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465,
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    });
  }
  return transporte;
}

/** Envia (ou grava, no modo arquivo) um e-mail. Lança erro se o envio falhar. */
async function enviarEmail({ para, assunto, html, texto }) {
  if (MODO === 'smtp') {
    const info = await smtp().sendMail({ from: REMETENTE, to: para, subject: assunto, html, text: texto });
    return { id: info.messageId };
  }
  const id = gravarNaCaixa({ para, assunto, html, texto });
  console.log(`[email] "${assunto}" para ${para} (veja em ${APP_URL}/dev/emails)`);
  return { id };
}

/** Grava o e-mail na caixa de saída local (data/emails). `em` (Date) permite registrar uma data simulada. */
function gravarNaCaixa({ para, assunto, html, texto, em = new Date() }) {
  fs.mkdirSync(PASTA, { recursive: true });
  const nome = `${em.getTime()}-${Math.random().toString(36).slice(2, 8)}`;
  fs.writeFileSync(path.join(PASTA, `${nome}.html`), html);
  fs.writeFileSync(path.join(PASTA, `${nome}.json`), JSON.stringify({ para, assunto, texto, em: em.toISOString() }, null, 2));
  return nome;
}

/* ---------- Modelo visual dos e-mails (HTML com estilos inline, como os clientes de e-mail exigem) ---------- */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * @param {{ titulo: string, saudacao?: string, paragrafos?: string[], detalhes?: [string,string][], destaque?: {titulo:string,texto:string,cor?:string},
 *           botao?: {texto:string,url:string}, observacao?: string, cor?: string }} m  (textos simples; tudo é escapado)
 */
function montarEmail(m) {
  const cor = m.cor || '#005440';
  const p = (t) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.55;color:#1d1d1b">${esc(t)}</p>`;
  const detalhes = m.detalhes?.length ? `
    <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;margin:6px 0 18px;border-collapse:collapse;background:#f6f3f0;border-radius:10px">
      ${m.detalhes.map(([k, v]) => `<tr><td style="padding:9px 14px;font-size:13px;color:#6b6b66;width:38%">${esc(k)}</td><td style="padding:9px 14px;font-size:14px;font-weight:600;color:#1d1d1b">${esc(v)}</td></tr>`).join('')}
    </table>` : '';
  const destaque = m.destaque ? `
    <div style="margin:4px 0 18px;padding:12px 14px;border-left:4px solid ${m.destaque.cor || '#c27c0e'};background:#fdf6e9;border-radius:6px">
      <p style="margin:0 0 4px;font-size:14px;font-weight:700;color:#1d1d1b">${esc(m.destaque.titulo)}</p>
      <p style="margin:0;font-size:14px;line-height:1.5;color:#3d3a35">${esc(m.destaque.texto)}</p>
    </div>` : '';
  const botao = m.botao ? `
    <p style="margin:8px 0 18px"><a href="${esc(m.botao.url)}" style="display:inline-block;padding:12px 22px;border-radius:8px;background:${cor};color:#ffffff;font-size:15px;font-weight:700;text-decoration:none">${esc(m.botao.texto)}</a></p>` : '';
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(m.titulo)}</title></head>
<body style="margin:0;padding:0;background:#fcf9f4;font-family:Inter,Segoe UI,Roboto,Arial,sans-serif">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fcf9f4;padding:24px 12px"><tr><td align="center">
    <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;max-width:560px;background:#ffffff;border:1px solid #ebe6df;border-radius:14px;overflow:hidden">
      <tr><td style="padding:18px 24px;background:${cor};color:#ffffff;font-size:20px;font-weight:800;letter-spacing:-.02em">Arena+</td></tr>
      <tr><td style="padding:24px">
        <h1 style="margin:0 0 14px;font-size:21px;line-height:1.3;color:#1d1d1b">${esc(m.titulo)}</h1>
        ${m.saudacao ? p(m.saudacao) : ''}${(m.paragrafos || []).map(p).join('')}${destaque}${detalhes}${botao}
        ${m.observacao ? `<p style="margin:0;font-size:12.5px;line-height:1.5;color:#6b6b66">${esc(m.observacao)}</p>` : ''}
      </td></tr>
      <tr><td style="padding:14px 24px;border-top:1px solid #ebe6df;font-size:12px;color:#8a857e">Este é um e-mail automático do Arena+. Não responda; para falar com a arena, use as Mensagens no sistema.</td></tr>
    </table>
  </td></tr></table>
</body></html>`;
  const texto = [m.titulo, '', m.saudacao, ...(m.paragrafos || []),
    m.destaque ? `${m.destaque.titulo}: ${m.destaque.texto}` : null,
    ...(m.detalhes || []).map(([k, v]) => `${k}: ${v}`),
    m.botao ? `${m.botao.texto}: ${m.botao.url}` : null, m.observacao].filter((x) => x != null).join('\n');
  return { html, texto };
}

/* ---------- Caixa de saída local (só no modo arquivo e fora de produção) ---------- */
function listarCaixa(busca = '') {
  if (!fs.existsSync(PASTA)) return { itens: [], total: 0 };
  const q = busca.trim().toLowerCase();
  const todos = fs.readdirSync(PASTA).filter((f) => f.endsWith('.json')).sort().reverse().map((f) => {
    try { return { id: f.slice(0, -5), ...JSON.parse(fs.readFileSync(path.join(PASTA, f), 'utf8')) }; } catch { return null; }
  }).filter((e) => e && (!q || `${e.para} ${e.assunto}`.toLowerCase().includes(q)));
  return { itens: todos.slice(0, 500), total: todos.length };
}
function rotasCaixa(app) {
  if (MODO !== 'arquivo' || process.env.NODE_ENV === 'production') return;
  app.get('/dev/emails', (req, res) => {
    const busca = String(req.query.q ?? '').slice(0, 100);
    const { itens, total } = listarCaixa(busca);
    const dt = (iso) => new Date(iso).toLocaleString('pt-BR', { timeZone: process.env.ARENA_TZ || 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' });
    res.type('html').send(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Caixa de saída · Arena+</title>
<style>body{margin:0;font-family:Inter,Segoe UI,Arial,sans-serif;background:#fcf9f4;color:#1d1d1b}
header{padding:18px 28px;background:#005440;color:#fff}header b{font-size:20px}header p{margin:4px 0 0;color:#bfe3d4;font-size:13px}
.wrap{display:grid;grid-template-columns:380px 1fr;height:calc(100vh - 78px)}ul{flex:1;margin:0;padding:0;list-style:none;overflow:auto}
li a{display:block;padding:12px 16px;border-bottom:1px solid #f0ece6;color:inherit;text-decoration:none}li a:hover,li a:focus,li a.ativo{background:#e3f1ea}
li b{display:block;font-size:14px}li small{color:#6b6b66;font-size:12px}iframe{width:100%;height:100%;border:0;background:#fcf9f4}
.vazio{padding:24px;color:#6b6b66}.lado{display:flex;flex-direction:column;min-height:0;border-right:1px solid #ebe6df;background:#fff}
form{display:flex;gap:6px;padding:10px;border-bottom:1px solid #ebe6df}form input{flex:1;padding:8px 10px;border:1px solid #ddd6cc;border-radius:8px;font:inherit}
form button{padding:8px 12px;border:0;border-radius:8px;background:#005440;color:#fff;font:inherit;font-weight:600}.conta{padding:6px 14px;font-size:12px;color:#6b6b66}</style></head><body>
<header><b>Caixa de saída (modo de desenvolvimento)</b><p>E-mails que o Arena+ teria enviado. Configure SMTP_HOST no .env para enviar de verdade.</p></header>
<div class="wrap"><div class="lado"><form method="get" action="/dev/emails"><input name="q" value="${esc(busca)}" placeholder="Buscar por destinatário ou assunto" aria-label="Buscar e-mails"><button>Buscar</button></form>
<p class="conta">${total} e-mail${total === 1 ? '' : 's'}${total > itens.length ? ` (mostrando os ${itens.length} mais recentes)` : ''}</p><ul>${itens.length ? itens.map((e, i) => `<li><a href="/dev/emails/${e.id}" target="ver"${i ? '' : ' class="ativo"'}><b>${esc(e.assunto)}</b><small>Para ${esc(e.para)} · ${esc(dt(e.em))}</small></a></li>`).join('') : '<li class="vazio">Nenhum e-mail encontrado.</li>'}</ul></div>
<iframe name="ver" title="E-mail selecionado" ${itens[0] ? `src="/dev/emails/${itens[0].id}"` : ''}></iframe></div></body></html>`);
  });
  app.get('/dev/emails/:id', (req, res) => {
    const id = String(req.params.id);
    const arq = path.join(PASTA, `${id}.html`);
    if (!/^[0-9]+-[a-z0-9]+$/.test(id) || !fs.existsSync(arq)) return res.status(404).send('E-mail não encontrado.');
    res.type('html').send(fs.readFileSync(arq, 'utf8'));
  });
}

module.exports = { enviarEmail, montarEmail, gravarNaCaixa, rotasCaixa, MODO, APP_URL, PASTA, esc };
