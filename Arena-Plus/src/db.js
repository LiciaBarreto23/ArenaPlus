const Database = require('better-sqlite3');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '..', 'data');
fs.mkdirSync(dir, { recursive: true });

const db = new Database(process.env.DB_FILE || path.join(dir, 'arena.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS usuario (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    nome        TEXT    NOT NULL,
    email       TEXT    NOT NULL UNIQUE,
    senha_hash  TEXT    NOT NULL,
    telefone    TEXT,
    cpf         TEXT    UNIQUE,
    perfil      TEXT    NOT NULL DEFAULT 'usuario'
                CHECK (perfil IN ('usuario','funcionario','administrador')),
    nome_arena  TEXT,
    ativo       INTEGER NOT NULL DEFAULT 1,
    criado_em   TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  /* ---------- Quadras e horários ---------- */
  CREATE TABLE IF NOT EXISTS modalidade (
    id     INTEGER PRIMARY KEY AUTOINCREMENT,
    nome   TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    ativo  INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE IF NOT EXISTS quadra (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    arena_id         INTEGER REFERENCES usuario(id),  -- administrador dono da arena (usuario.nome_arena)
    nome             TEXT    NOT NULL,
    descricao        TEXT,
    preco_hora       NUMERIC NOT NULL CHECK (preco_hora > 0),
    hora_abertura    TEXT    NOT NULL,
    hora_fechamento  TEXT    NOT NULL,
    ativa            INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE IF NOT EXISTS quadra_modalidade (
    quadra_id      INTEGER NOT NULL REFERENCES quadra(id) ON DELETE CASCADE,
    modalidade_id  INTEGER NOT NULL REFERENCES modalidade(id),
    PRIMARY KEY (quadra_id, modalidade_id)
  );

  CREATE TABLE IF NOT EXISTS bloqueio_horario (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    quadra_id       INTEGER NOT NULL REFERENCES quadra(id) ON DELETE CASCADE,
    funcionario_id  INTEGER REFERENCES usuario(id),
    inicio          TEXT    NOT NULL,
    fim             TEXT    NOT NULL,
    motivo          TEXT    CHECK (motivo IN ('manutencao','evento','outro')),
    descricao       TEXT
  );

  /* ---------- Reservas e operação ---------- */
  CREATE TABLE IF NOT EXISTS reserva (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    cliente_id           INTEGER NOT NULL REFERENCES usuario(id),
    quadra_id            INTEGER NOT NULL REFERENCES quadra(id),
    modalidade_id        INTEGER NOT NULL REFERENCES modalidade(id),
    criado_por           INTEGER NOT NULL REFERENCES usuario(id),
    inicio               TEXT    NOT NULL,
    fim                  TEXT    NOT NULL,
    valor_total          NUMERIC NOT NULL,
    status               TEXT    NOT NULL DEFAULT 'pendente'
                         CHECK (status IN ('pendente','confirmada','em_andamento','concluida','cancelada','nao_compareceu')),
    origem               TEXT    NOT NULL DEFAULT 'online' CHECK (origem IN ('online','balcao')),
    cancelada_em         TEXT,
    motivo_cancelamento  TEXT,
    criado_em            TEXT    NOT NULL DEFAULT (datetime('now')),
    CHECK (fim > inicio)
  );
  CREATE INDEX IF NOT EXISTS ix_reserva_quadra_inicio ON reserva (quadra_id, inicio);
  CREATE INDEX IF NOT EXISTS ix_reserva_cliente ON reserva (cliente_id, inicio);
  CREATE INDEX IF NOT EXISTS ix_bloqueio_quadra_inicio ON bloqueio_horario (quadra_id, inicio);

  /* ---------- Operação da arena (funcionário) ---------- */
  CREATE TABLE IF NOT EXISTS checkin_checkout (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    reserva_id      INTEGER NOT NULL UNIQUE REFERENCES reserva(id),
    funcionario_id  INTEGER REFERENCES usuario(id),
    checkin_em      TEXT    NOT NULL,
    checkout_em     TEXT
  );

  CREATE TABLE IF NOT EXISTS ocorrencia (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    reserva_id      INTEGER NOT NULL REFERENCES reserva(id),
    funcionario_id  INTEGER REFERENCES usuario(id),
    tipo            TEXT    NOT NULL CHECK (tipo IN ('dano','atraso','acidente','conduta','outro')),
    descricao       TEXT    NOT NULL,
    registrada_em   TEXT    NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ix_ocorrencia_reserva ON ocorrencia (reserva_id);

  /* ---------- Comunicação (US08, US10) ---------- */
  -- Uma conversa por cliente e arena; a equipe da arena (funcionários e administrador) atende.
  CREATE TABLE IF NOT EXISTS conversa (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    arena_id        INTEGER NOT NULL REFERENCES usuario(id),
    cliente_id      INTEGER NOT NULL REFERENCES usuario(id),
    funcionario_id  INTEGER REFERENCES usuario(id),          -- quem respondeu por último
    reserva_id      INTEGER REFERENCES reserva(id) ON DELETE SET NULL,
    status          TEXT    NOT NULL DEFAULT 'aberta' CHECK (status IN ('aberta','encerrada')),
    criada_em       TEXT    NOT NULL,
    atualizada_em   TEXT    NOT NULL,
    UNIQUE (arena_id, cliente_id)
  );

  CREATE TABLE IF NOT EXISTS mensagem (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    conversa_id   INTEGER NOT NULL REFERENCES conversa(id) ON DELETE CASCADE,
    remetente_id  INTEGER NOT NULL REFERENCES usuario(id),
    conteudo      TEXT    NOT NULL,
    lida          INTEGER NOT NULL DEFAULT 0,               -- lida pelo outro lado da conversa
    enviada_em    TEXT    NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ix_mensagem_conversa ON mensagem (conversa_id, id);
  CREATE INDEX IF NOT EXISTS ix_mensagem_enviada ON mensagem (enviada_em);

  /* ---------- Equipe: convites de funcionário ---------- */
  -- O administrador convida pelo e-mail; o funcionário cria a conta na tela de cadastro (aba Funcionário).
  CREATE TABLE IF NOT EXISTS convite_funcionario (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    arena_id    INTEGER NOT NULL REFERENCES usuario(id),
    email       TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    criado_em   TEXT    NOT NULL,
    usado_em    TEXT,
    usuario_id  INTEGER REFERENCES usuario(id)
  );
`);

// Funcionário pertence à arena (administrador) que o convidou.
if (!db.prepare('PRAGMA table_info(usuario)').all().some((c) => c.name === 'arena_id')) {
  db.exec('ALTER TABLE usuario ADD COLUMN arena_id INTEGER REFERENCES usuario(id)');
}

if (!db.prepare('PRAGMA table_info(quadra)').all().some((c) => c.name === 'arena_id')) {
  db.exec('ALTER TABLE quadra ADD COLUMN arena_id INTEGER REFERENCES usuario(id)');
}
db.exec(`
  UPDATE quadra SET arena_id = (SELECT MIN(id) FROM usuario WHERE perfil = 'administrador') WHERE arena_id IS NULL;
  CREATE INDEX IF NOT EXISTS ix_quadra_arena ON quadra (arena_id);
`);

for (const q of db.prepare("SELECT id, hora_abertura a, hora_fechamento f FROM quadra WHERE substr(hora_abertura,4,2) <> '00' OR substr(hora_fechamento,4,2) <> '00'").all()) {
  const h = (t) => Number(t.slice(0, 2));
  const a = `${String(Math.min(h(q.a) + 1, 23)).padStart(2, '0')}:00`;
  const f = q.f.slice(3) === '00' ? q.f : `${String(h(q.f)).padStart(2, '0')}:00`;
  db.prepare('UPDATE quadra SET hora_abertura = ?, hora_fechamento = ? WHERE id = ?').run(q.a.slice(3) === '00' ? q.a : a, f, q.id);
}

// Quadras: dias da semana em que ficam disponíveis (0 = domingo … 6 = sábado) e aviso para os outros dias
// (ex.: "Exclusiva para aulas nos dias de semana"), e preços especiais por faixa de horário (ex.: happy hour).
if (!db.prepare('PRAGMA table_info(quadra)').all().some((c) => c.name === 'dias_semana')) {
  db.exec("ALTER TABLE quadra ADD COLUMN dias_semana TEXT NOT NULL DEFAULT '0123456'");
  db.exec('ALTER TABLE quadra ADD COLUMN aviso_indisponivel TEXT');
}
db.exec(`
  CREATE TABLE IF NOT EXISTS quadra_preco (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    quadra_id   INTEGER NOT NULL REFERENCES quadra(id) ON DELETE CASCADE,
    nome        TEXT    NOT NULL,
    dias        TEXT    NOT NULL,             -- dias da semana em que vale (ex.: '12345' = segunda a sexta)
    hora_inicio TEXT    NOT NULL,             -- HH:00
    hora_fim    TEXT    NOT NULL,             -- HH:00 ('00:00' = meia-noite)
    preco_hora  REAL    NOT NULL CHECK (preco_hora > 0)
  );
  CREATE INDEX IF NOT EXISTS ix_quadra_preco_quadra ON quadra_preco (quadra_id);
`);

// US03 — Recuperação de senha: guarda só o hash do token enviado por e-mail (válido por 1 hora, uso único).
// US09 — Notificações por e-mail: registro de cada envio e do resultado (enviado/falhou), para conferência.
db.exec(`
  CREATE TABLE IF NOT EXISTS token_recuperacao_senha (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    usuario_id INTEGER NOT NULL REFERENCES usuario(id) ON DELETE CASCADE,
    token_hash TEXT    NOT NULL UNIQUE,
    expira_em  TEXT    NOT NULL,
    usado_em   TEXT,
    criado_em  TEXT    NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ix_token_usuario ON token_recuperacao_senha (usuario_id);

  CREATE TABLE IF NOT EXISTS notificacao_email (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    usuario_id   INTEGER NOT NULL REFERENCES usuario(id) ON DELETE CASCADE,
    reserva_id   INTEGER REFERENCES reserva(id) ON DELETE SET NULL,
    tipo         TEXT    NOT NULL CHECK (tipo IN ('reserva_registrada','confirmacao','inicio','alteracao','cancelamento',
                                                  'ocorrencia','lembrete','recuperacao_senha','senha_alterada','boas_vindas')),
    assunto      TEXT    NOT NULL,
    status_envio TEXT    NOT NULL DEFAULT 'pendente' CHECK (status_envio IN ('pendente','enviado','falhou')),
    tentativas   INTEGER NOT NULL DEFAULT 0,
    erro         TEXT,
    criada_em    TEXT    NOT NULL,
    enviada_em   TEXT
  );
  CREATE INDEX IF NOT EXISTS ix_notificacao_reserva ON notificacao_email (reserva_id, tipo);
  -- Um lembrete por reserva, mesmo com o servidor verificando de tempos em tempos.
  CREATE UNIQUE INDEX IF NOT EXISTS ux_notificacao_lembrete ON notificacao_email (reserva_id) WHERE tipo = 'lembrete';
`);

// Épico 5 — Análise de dados com IA (US21) e indicadores/insights explicáveis (US22).
// Cada análise guarda os dados agregados que foram enviados ao modelo (dados_entrada) e a resposta dele (resultado).
db.exec(`
  CREATE TABLE IF NOT EXISTS analise_ia (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    solicitada_por INTEGER NOT NULL REFERENCES usuario(id),
    tipo           TEXT NOT NULL DEFAULT 'dashboard' CHECK (tipo IN ('dashboard')),
    periodo_inicio TEXT NOT NULL,
    periodo_fim    TEXT NOT NULL,
    modelo_ia      TEXT NOT NULL,
    dados_entrada  TEXT NOT NULL,
    resultado      TEXT,
    status         TEXT NOT NULL CHECK (status IN ('concluida','regras','erro')),
    gerada_em      TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ix_analise_ia_usuario ON analise_ia (solicitada_por, gerada_em);

  CREATE TABLE IF NOT EXISTS indicador_dashboard (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    analise_id     INTEGER NOT NULL REFERENCES analise_ia(id) ON DELETE CASCADE,
    chave          TEXT NOT NULL,
    nome           TEXT NOT NULL,
    valor_sistema  REAL NOT NULL,
    valor_ia       REAL,
    unidade        TEXT NOT NULL,
    periodo_inicio TEXT NOT NULL,
    periodo_fim    TEXT NOT NULL,
    explicacao     TEXT NOT NULL,
    atualizado_em  TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ix_indicador_analise ON indicador_dashboard (analise_id);

  CREATE TABLE IF NOT EXISTS insight_ia (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    analise_id        INTEGER NOT NULL REFERENCES analise_ia(id) ON DELETE CASCADE,
    indicador_id      INTEGER REFERENCES indicador_dashboard(id) ON DELETE SET NULL,
    titulo            TEXT NOT NULL,
    descricao         TEXT NOT NULL,
    tipo              TEXT NOT NULL CHECK (tipo IN ('alerta','oportunidade','tendencia','destaque')),
    prioridade        TEXT NOT NULL CHECK (prioridade IN ('alta','media','baixa')),
    sugestao          TEXT,
    evidencias        TEXT NOT NULL,
    explicacao_origem TEXT NOT NULL,
    criado_em         TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ix_insight_analise ON insight_ia (analise_id);
`);

const semear = db.prepare('INSERT OR IGNORE INTO modalidade (nome) VALUES (?)');
for (const m of ['Futebol Society', 'Futsal', 'Vôlei', 'Vôlei de Praia', 'Beach Tennis', 'Futevôlei', 'Tênis', 'Padel', 'Basquete'])
  semear.run(m);

module.exports = db;
