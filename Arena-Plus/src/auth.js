const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('node:crypto');
const rateLimit = require('express-rate-limit');
const db = require('./db');
const { agora, somarMin } = require('./tempo');
const { registrarEEnviar, primeiroNome } = require('./notificacoes');
const { APP_URL } = require('./email');

const IS_PROD = process.env.NODE_ENV === 'production';
const SECRET =
  process.env.JWT_SECRET ||
  (() => {
    if (IS_PROD) throw new Error('Defina JWT_SECRET em produção.');
    console.warn('[auth] JWT_SECRET ausente: usando segredo temporário (sessões caem ao reiniciar).');
    return crypto.randomBytes(32).toString('hex');
  })();

const COOKIE = 'arena_token';
const SESSAO_MS = 7 * 24 * 60 * 60 * 1000;
const BCRYPT_COST = 12;
const DUMMY_HASH = bcrypt.hashSync('arena-senha-inexistente', BCRYPT_COST); // iguala o tempo de resposta quando o usuário não existe
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// Funcionário mostra o nome da arena que o contratou.
const nomeArenaDe = (u) => (u.perfil === 'funcionario' && u.arena_id
  ? db.prepare("SELECT COALESCE(NULLIF(TRIM(nome_arena), ''), nome) AS n FROM usuario WHERE id = ?").get(u.arena_id)?.n
  : u.nome_arena);
const publico = (u) => ({
  id: u.id, nome: u.nome, email: u.email, telefone: u.telefone,
  perfil: u.perfil, nomeArena: nomeArenaDe(u) ?? null,
});

// Convite de funcionário ainda não usado, de uma arena ativa.
const conviteDe = (email) => db.prepare(`
  SELECT c.id, c.arena_id, COALESCE(NULLIF(TRIM(a.nome_arena), ''), a.nome) AS arena
  FROM convite_funcionario c JOIN usuario a ON a.id = c.arena_id AND a.ativo = 1
  WHERE c.email = ? AND c.usado_em IS NULL`).get(email);

// Tela inicial de cada perfil após entrar/cadastrar.
const INICIO = { administrador: '/admin/dashboard', usuario: '/reservas', funcionario: '/equipe/reservas' };
const inicioDo = (u) => INICIO[u.perfil] || '/painel';

function emitirSessao(res, u) {
  const token = jwt.sign({ sub: u.id, perfil: u.perfil }, SECRET, { expiresIn: '7d' });
  res.cookie(COOKIE, token, {
    httpOnly: true, sameSite: 'lax', secure: IS_PROD, maxAge: SESSAO_MS, path: '/',
  });
}

//  Middlewares reutilizáveis
function exigirAuth(req, res, next) {
  try {
    const { sub } = jwt.verify(req.cookies[COOKIE] || '', SECRET);
    const u = db.prepare('SELECT * FROM usuario WHERE id = ?').get(sub);
    if (!u || !u.ativo) throw new Error('sessão inválida');
    req.usuario = u;
    next();
  } catch {
    res.status(401).json({ mensagem: 'Sessão expirada. Entre novamente.' });
  }
}
const exigirPerfil = (...perfis) => (req, res, next) =>
  perfis.includes(req.usuario.perfil)
    ? next()
    : res.status(403).json({ mensagem: 'Você não tem permissão para acessar este recurso.' });

// Validação
function validarCadastro(b) {
  const e = {};
  const tipo = b.tipo;
  const admin = tipo === 'administrador';
  if (!['atleta', 'administrador', 'funcionario'].includes(tipo)) e.tipo = 'Tipo de conta inválido.';

  const nome = String(b.nome ?? '').trim();
  if (nome.length < 3 || nome.length > 120)
    e.nome = admin ? 'Informe o nome do responsável.' : 'Informe seu nome completo.';

  const email = String(b.email ?? '').trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 254) e.email = 'Informe um e-mail válido.';

  const telefone = String(b.telefone ?? '').replace(/\D/g, '');
  if (!/^\d{10,11}$/.test(telefone)) e.telefone = 'Informe o número com DDD. Ex.: (11) 98765-4321.';

  const senha = String(b.senha ?? '');
  const min = tipo === 'atleta' ? 6 : 8; // atleta 6; administrador e funcionário 8
  if (senha.length < min) e.senha = `A senha deve ter no mínimo ${min} caracteres.`;
  else if (Buffer.byteLength(senha) > 72) e.senha = 'A senha é longa demais (máximo de 72 caracteres).';
  if (!admin && !e.senha && senha !== b.confirmarSenha) e.confirmarSenha = 'As senhas não coincidem.';

  let nomeArena = null;
  if (admin) {
    nomeArena = String(b.nomeArena ?? '').trim();
    if (nomeArena.length < 2 || nomeArena.length > 120) e.nomeArena = 'Informe o nome da arena ou complexo.';
  }
  if (b.aceitouTermos !== true) e.aceitouTermos = 'Aceite os Termos de Uso e a Política de Privacidade para continuar.';

  return { e, dados: { tipo, nome, email, telefone, senha, nomeArena } };
}

/* ---------- US03 — Recuperação de senha ---------- */
// O link enviado por e-mail leva um token aleatório; no banco fica só o hash dele (SHA-256), com validade e uso único.
const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const minimoSenha = (u) => (u.perfil === 'usuario' ? 6 : 8); // atleta 6; administrador e funcionário 8

function criarToken(usuarioId, minutos) {
  const t = agora();
  db.prepare('UPDATE token_recuperacao_senha SET usado_em = ? WHERE usuario_id = ? AND usado_em IS NULL').run(t, usuarioId); // só o último link vale
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO token_recuperacao_senha (usuario_id, token_hash, expira_em, criado_em) VALUES (?,?,?,?)')
    .run(usuarioId, hashToken(token), somarMin(t, minutos), t);
  return token;
}

/** Envia o link para criar uma nova senha. boasVindas: conta criada pela arena no balcão (link vale 7 dias). */
function enviarLinkSenha(u, { boasVindas = false, arena = null } = {}) {
  const minutos = boasVindas ? 7 * 24 * 60 : 60;
  const url = `${APP_URL}/redefinir-senha?token=${criarToken(u.id, minutos)}`;
  return registrarEEnviar({
    usuarioId: u.id, tipo: boasVindas ? 'boas_vindas' : 'recuperacao_senha', para: u.email,
    modelo: boasVindas ? {
      assunto: `Sua conta no Arena+ foi criada${arena ? ` pela ${arena}` : ''}`,
      titulo: 'Bem-vindo ao Arena+', saudacao: `Olá, ${primeiroNome(u.nome)}!`,
      paragrafos: [`${arena ? `A ${arena}` : 'A arena'} criou uma conta para você no Arena+. Crie sua senha para acompanhar suas reservas e reservar quadras pelo site.`],
      botao: { texto: 'Criar minha senha', url },
      observacao: 'O link vale por 7 dias e só pode ser usado uma vez. Depois disso, use "Esqueceu a senha?" na tela de login.',
    } : {
      assunto: 'Redefinição de senha do Arena+',
      titulo: 'Vamos criar uma nova senha', saudacao: `Olá, ${primeiroNome(u.nome)}!`,
      paragrafos: ['Recebemos um pedido para redefinir a senha da sua conta. Clique no botão para criar uma nova senha.'],
      botao: { texto: 'Criar nova senha', url },
      observacao: 'O link vale por 1 hora e só pode ser usado uma vez. Se você não pediu, ignore este e-mail: sua senha continua a mesma.',
    },
  });
}

/** Token válido (existe, não usado, dentro da validade, conta ativa) → { token, usuario } */
function tokenValido(token) {
  if (!token || String(token).length > 100) return null;
  const t = db.prepare('SELECT * FROM token_recuperacao_senha WHERE token_hash = ?').get(hashToken(token));
  if (!t || t.usado_em || t.expira_em <= agora()) return null;
  const u = db.prepare('SELECT * FROM usuario WHERE id = ? AND ativo = 1').get(t.usuario_id);
  return u ? { t, u } : null;
}

// Rotas
const router = express.Router();
const limite = (max, janelaMin, mensagem, extra = {}) =>
  rateLimit({ windowMs: janelaMin * 60 * 1000, limit: max, standardHeaders: true, legacyHeaders: false,
              message: { mensagem }, ...extra });

router.post('/register', limite(20, 60, 'Muitos cadastros em pouco tempo. Tente novamente mais tarde.'), async (req, res) => {
  const { e, dados } = validarCadastro(req.body ?? {});
  if (Object.keys(e).length) return res.status(400).json({ mensagem: 'Revise os campos destacados.', erros: e });

  if (dados.tipo === 'administrador' && process.env.PERMITIR_CADASTRO_ADMIN === 'false')
    return res.status(403).json({ mensagem: 'O cadastro de administradores está desabilitado.' });

  // Funcionário só se cadastra com um e-mail convidado pela arena; e-mail convidado não vira atleta nem administrador.
  const convite = conviteDe(dados.email);
  if (dados.tipo === 'funcionario' && !convite)
    return res.status(403).json({ mensagem: 'Revise os campos destacados.', erros: { email: 'Não há convite para este e-mail. Confirme com a administração da arena.' } });
  if (dados.tipo !== 'funcionario' && convite)
    return res.status(409).json({ mensagem: 'Revise os campos destacados.', erros: { email: `Este e-mail foi convidado como funcionário da ${convite.arena}. Use a aba Funcionário.` } });

  try {
    const hash = await bcrypt.hash(dados.senha, BCRYPT_COST);
    const perfil = { administrador: 'administrador', funcionario: 'funcionario' }[dados.tipo] || 'usuario';
    const { lastInsertRowid } = db.transaction(() => {
      const r = db
        .prepare('INSERT INTO usuario (nome, email, senha_hash, telefone, perfil, nome_arena, arena_id, criado_em) VALUES (?,?,?,?,?,?,?,?)')
        .run(dados.nome, dados.email, hash, dados.telefone, perfil, dados.nomeArena, convite?.arena_id ?? null, agora());
      if (convite) db.prepare('UPDATE convite_funcionario SET usado_em = ?, usuario_id = ? WHERE id = ?').run(agora(), r.lastInsertRowid, convite.id);
      return r;
    })();
    const u = db.prepare('SELECT * FROM usuario WHERE id = ?').get(lastInsertRowid);
    emitirSessao(res, u);
    res.status(201).json({ usuario: publico(u), redirecionarPara: inicioDo(u) });
  } catch (err) {
    if (String(err.code).startsWith('SQLITE_CONSTRAINT'))
      return res.status(409).json({ mensagem: 'Revise os campos destacados.', erros: { email: 'Este e-mail já está cadastrado. Tente entrar.' } });
    console.error('[register]', err);
    res.status(500).json({ mensagem: 'Erro interno ao criar a conta. Tente novamente.' });
  }
});

router.post('/login',
  limite(10, 15, 'Muitas tentativas de login. Aguarde alguns minutos e tente novamente.', { skipSuccessfulRequests: true }),
  async (req, res) => {
    const id = String(req.body?.identificador ?? '').trim().toLowerCase();
    const senha = String(req.body?.senha ?? '');
    const erros = {};
    if (!id) erros.identificador = 'Informe seu e-mail.';
    if (!senha) erros.senha = 'Informe sua senha.';
    if (Object.keys(erros).length) return res.status(400).json({ mensagem: 'Preencha os campos obrigatórios.', erros });

    const digitos = id.replace(/\D/g, '');
    const u = id.includes('@')
      ? db.prepare('SELECT * FROM usuario WHERE email = ?').get(id)
      : digitos.length === 11 ? db.prepare('SELECT * FROM usuario WHERE cpf = ?').get(digitos) : undefined;

    const ok = await bcrypt.compare(senha, u?.senha_hash ?? DUMMY_HASH);
    if (!u || !ok) return res.status(401).json({ mensagem: 'E-mail ou senha incorretos.' });
    if (!u.ativo) return res.status(403).json({ mensagem: 'Sua conta está desativada. Procure a administração da arena.' });

    emitirSessao(res, u);
    res.json({ usuario: publico(u), redirecionarPara: inicioDo(u) });
  });

// Usado pela aba Funcionário do cadastro: o e-mail tem convite? (devolve só o nome da arena)
router.get('/convite', limite(60, 15, 'Muitas consultas. Aguarde alguns minutos.'), (req, res) => {
  const email = String(req.query.email ?? '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return res.status(400).json({ mensagem: 'Informe um e-mail válido.' });
  const c = conviteDe(email);
  res.json(c ? { convidado: true, arena: c.arena } : { convidado: false });
});

// Pedir o link. A resposta é sempre a mesma, exista ou não a conta (não revela quais e-mails estão cadastrados).
router.post('/recuperar-senha', limite(5, 15, 'Muitos pedidos de redefinição. Aguarde alguns minutos e tente novamente.'), (req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 254)
    return res.status(400).json({ mensagem: 'Informe um e-mail válido.', erros: { email: 'Informe o e-mail da sua conta.' } });
  const u = db.prepare('SELECT * FROM usuario WHERE email = ? AND ativo = 1').get(email);
  if (u) enviarLinkSenha(u);
  res.json({ mensagem: `Se houver uma conta com ${email}, enviamos um link para criar uma nova senha. Confira também a caixa de spam. O link vale por 1 hora.` });
});

// A tela de nova senha consulta se o link ainda vale (e qual o tamanho mínimo da senha).
router.get('/redefinir-senha', limite(30, 15, 'Muitas consultas. Aguarde alguns minutos.'), (req, res) => {
  const v = tokenValido(req.query.token);
  if (!v) return res.status(410).json({ mensagem: 'Este link expirou ou já foi usado. Peça um novo link.' });
  const [nome, dominio] = v.u.email.split('@');
  res.json({ valido: true, email: `${nome.slice(0, 2)}${'•'.repeat(Math.max(1, nome.length - 2))}@${dominio}`, minimo: minimoSenha(v.u) });
});

router.post('/redefinir-senha', limite(10, 15, 'Muitas tentativas. Aguarde alguns minutos.'), async (req, res) => {
  const v = tokenValido(req.body?.token);
  if (!v) return res.status(410).json({ mensagem: 'Este link expirou ou já foi usado. Peça um novo link.' });
  const senha = String(req.body?.senha ?? ''), min = minimoSenha(v.u);
  const erros = {};
  if (senha.length < min) erros.senha = `A senha deve ter no mínimo ${min} caracteres.`;
  else if (Buffer.byteLength(senha) > 72) erros.senha = 'A senha é longa demais (máximo de 72 caracteres).';
  else if (senha !== req.body?.confirmarSenha) erros.confirmarSenha = 'As senhas não coincidem.';
  if (Object.keys(erros).length) return res.status(400).json({ mensagem: 'Revise os campos destacados.', erros });

  const hash = await bcrypt.hash(senha, BCRYPT_COST);
  const t = agora();
  db.transaction(() => {
    db.prepare('UPDATE usuario SET senha_hash = ? WHERE id = ?').run(hash, v.u.id);
    db.prepare('UPDATE token_recuperacao_senha SET usado_em = ? WHERE usuario_id = ? AND usado_em IS NULL').run(t, v.u.id);
  })();
  registrarEEnviar({
    usuarioId: v.u.id, tipo: 'senha_alterada', para: v.u.email,
    modelo: {
      assunto: 'Sua senha do Arena+ foi alterada', titulo: 'Senha alterada', saudacao: `Olá, ${primeiroNome(v.u.nome)}!`,
      paragrafos: [`A senha da sua conta foi alterada em ${t.slice(8, 10)}/${t.slice(5, 7)} às ${t.slice(11, 16)}.`],
      observacao: 'Se não foi você, peça uma nova senha em "Esqueceu a senha?" na tela de login e avise a arena.',
    },
  });
  emitirSessao(res, v.u); // o link provou que a pessoa tem acesso ao e-mail: já entra no sistema
  res.json({ mensagem: 'Senha alterada.', redirecionarPara: inicioDo(v.u) });
});

router.post('/logout', (_req, res) => { res.clearCookie(COOKIE, { path: '/' }); res.status(204).end(); });
router.get('/me', exigirAuth, (req, res) => res.json({ usuario: publico(req.usuario), inicio: inicioDo(req.usuario) }));

module.exports = { router, exigirAuth, exigirPerfil, enviarLinkSenha };
