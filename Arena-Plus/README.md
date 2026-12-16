# Arena+

Plataforma web responsiva para gerenciar arenas esportivas: reservas de quadras pelo atleta e no balcão, operação da
arena (check-in/check-out, bloqueios, ocorrências), mensagens, e-mails automáticos, dashboard administrativo e
Inteligência Artificial local (Ollama) para análise dos dados e assistente do administrador.

Tecnologias: Node.js 22+, Express 5, SQLite (better-sqlite3), HTML/CSS/JavaScript puro, Nodemailer e Ollama.

## Como rodar
```bash
npm install
cp .env.example .env        # no Windows: copy .env.example .env  (ajuste JWT_SECRET)
npm start                   # http://localhost:3000
```
IA local (opcional, mas necessária para as análises com IA): instale o Ollama (https://ollama.com) e rode
`ollama pull gemma4:e4b`. Sem o Ollama, a análise e o assistente funcionam em modo por regras.
No Windows, se o PowerShell bloquear o `npm`, use `npm.cmd` (ex.: `npm.cmd start`).

## Contas de demonstração
| Arena | Perfil | E-mail | Senha |
|---|---|---|---|
| ArenaSummer | Administradora (Marina Alves) | `admin@arenasummer.com` | `Summer@2026` |
| ArenaSummer | Funcionário (Bruno Costa) | `funcionario@arenasummer.com` | `Summer@2026` |
| ArenaBeach | Administradora e funcionário | contas já cadastradas | senha definida no cadastro |
| — | Atletas de teste | `*@teste.arenaplus` | `teste123` |

## Preparar o banco para a entrega
Com o servidor **parado**:
```bash
npm run entrega:preparar            # cria a ArenaSummer, popula as reservas e simula os e-mails
npm run entrega:preparar -- --emails # refaz só a simulação dos e-mails
```
O script (`scripts/preparar-entrega.js`):
1. Cria a arena **ArenaSummer** (administradora, funcionário já vinculado e 3 quadras: *Society Summer* com happy hour
   de seg a sex 14h–17h, *Quadra Poliesportiva* com manhã promocional e *Areia Summer* só aos sábados e domingos),
   um bloqueio de manutenção e uma conversa de cliente.
2. Popula reservas com os **atletas já cadastrados**: ArenaBeach de 01/12 a 20/12 e ArenaSummer de 01/11 a 20/12,
   respeitando horário, dias disponíveis, preços por faixa, bloqueios e conflitos. Passado: concluídas (com
   check-in/check-out), canceladas, faltas e ocorrências; futuro: pendentes ou confirmadas.
3. Simula os **e-mails** que o sistema teria enviado em cada reserva (registrada, confirmada, lembrete, partida
   começou, ocorrência, cancelamento), com a data em que teriam saído. Nada é enviado de verdade: os e-mails vão para
   `notificacao_email` e para a caixa de saída local `http://localhost:3000/dev/emails` (com busca).
4. Remove as análises de IA salvas (gere de novo no dashboard).

Outros comandos de banco:
```bash
npm run db:popular -- "Quadra 1" 2026-11   # popula uma quadra num mês (cria atletas de teste se faltarem)
npm run db:manter-reservas -- <email> <id> [<id> ...]   # deixa o atleta só com essas reservas
npm run db:limpar-reservas                 # apaga só as reservas
npm run db:zerar                           # apaga o banco inteiro
```

## Telas
| Rota | Perfil | Protótipo |
|---|---|---|
| `/login` | todos | 1 · Login |
| `/cadastro` | público | 2 · Cadastro de Atleta (aba **Atleta**) |
| `/cadastro#administrador` | público | 3 · Cadastro de Administrador (aba **Administrador**) |
| `/cadastro#funcionario` | convidado | Cadastro de Funcionário (aba **Funcionário**) |
| `/admin/dashboard` | administrador | 10 · Administrador › Dashboard (US17) |
| `/admin/reservas` | administrador | 12 · Administrador › Reservas (US18: consultar, editar e gerenciar) |
| `/admin/quadras` | administrador | 14 · Configurações › Quadras |
| `/admin/funcionarios` | administrador | Configurações › Funcionários |
| `/equipe/reservas` | funcionário | 8 · Funcionário › Reservas |
| `/reservas` | atleta | 4 · Painel / 5 · Reserva |
| `/mensagens` | atleta | 6 · Usuário › Mensagens |
| `/equipe/mensagens` | funcionário | 9 · Funcionário › Mensagens |
| `/admin/mensagens` | administrador | 13 · Administrador › Supervisão de Mensagens |

Após o login cada perfil vai direto para a sua tela (administrador → `/admin/dashboard`, atleta → `/reservas`, funcionário → `/equipe/reservas`).
Menu do funcionário: Reservas e Mensagens. O item Mensagens mostra quantas mensagens não lidas há (para o administrador: conversas aguardando resposta).

## Arenas
Cada administrador representa uma arena (o "Nome da arena / complexo" do cadastro) e cada quadra pertence à arena de quem a cadastrou
(`quadra.arena_id`). O administrador só vê e altera as quadras da própria arena; o nome da quadra é único dentro da arena.


## CRUD 1 — Quadras (administrador)
| Ação | Método e rota | Regras |
|---|---|---|
| Cadastrar | `POST /api/quadras` | nome único na arena, preço/h > 0, abertura e fechamento em **hora cheia** (fechamento `00:00` = meia-noite, mínimo 1 h de funcionamento), ao menos uma modalidade |
| Consultar / listar | `GET /api/quadras?status=todas\|ativas\|inativas&q=` · `GET /api/quadras/:id` | administrador: só as da própria arena · atleta: só ativas, filtráveis por `?arena=` |
| Editar | `PUT /api/quadras/:id` | mesmas regras do cadastro; reservas já feitas mantêm horário e valor |
| Desativar / reativar | `PATCH /api/quadras/:id/status` `{ ativa }` | quadra desativada some da tela de reserva; reservas existentes continuam valendo |
| Remover | `DELETE /api/quadras/:id` | só se a quadra **nunca** teve reserva (preserva histórico e indicadores); senão `409` sugerindo desativar |

Modalidades: `GET /api/modalidades` (lista) e `POST /api/modalidades` (administrador cria uma nova direto no formulário da quadra).

### Dias disponíveis e preços por horário
Na edição da quadra:
- **Dias disponíveis**: dias da semana em que a quadra pode ser reservada (ex.: só sábado e domingo, porque nos dias
  úteis ela é usada para aulas) e um **aviso** opcional para os outros dias ("Exclusiva para aulas nos dias de semana").
  Nesses dias a quadra aparece indisponível para o atleta e na agenda da equipe, e a reserva é recusada no servidor
  com o aviso. A ocupação do dashboard conta só os dias em que a quadra abre.
- **Preços por horário**: até 10 faixas com nome, dias, início, fim e preço por hora (ex.: "Happy hour", seg a sex,
  14h–17h, R$ 80/h). Cada hora da reserva é cobrada pela faixa que a cobre; fora das faixas vale o preço normal
  (ex.: sábado 13h–16h com happy hour das 14h às 17h = 1 h normal + 2 h de happy hour). As faixas precisam ficar dentro
  do horário de funcionamento, nos dias em que a quadra abre, e não podem se sobrepor. Na escolha do horário, os
  horários com preço especial mostram o nome da faixa e o total já sai calculado.
- Reservas já feitas mantêm o valor combinado. Regras em `src/precos.js` (servidor) e em `public/js/app.js` (tela).
- Banco: `quadra.dias_semana` (ex.: `'06'` = domingo e sábado), `quadra.aviso_indisponivel` e a tabela `quadra_preco`
  (`quadra_id`, `nome`, `dias`, `hora_inicio`, `hora_fim`, `preco_hora`).

## CRUD 2 — Reservas (atleta)
Confirmação de presença: o atleta só pode confirmar **de 48 horas antes até o horário de início** da reserva. Antes disso
o cartão mostra "Confirmação abre DD/MM às HH:MM" e o servidor recusa a confirmação (a equipe pode confirmar a qualquer momento).
| Ação | Método e rota | Regras |
|---|---|---|
| Criar | `POST /api/reservas` `{ quadraId, modalidadeId, data, horaInicio, duracao }` | quadra ativa; modalidade oferecida na quadra; dentro do horário de funcionamento; horário futuro; até 90 dias à frente; **locação de hora em hora**: início em hora cheia e duração de 1, 2, 3 ou 4 h; sem conflito com outra reserva/bloqueio da quadra nem com outra reserva do próprio atleta. Status inicial `pendente`, origem `online`, valor = preço/h × duração |
| Consultar | `GET /api/reservas?escopo=todas\|proximas\|historico\|canceladas` · `GET /api/reservas/:id` | só as reservas do próprio atleta; reservas cujo horário já passou viram `concluida` |
| Atualizar dados | `PATCH /api/reservas/:id` `{ quadraId?, modalidadeId?, data?, horaInicio?, duracao? }` | só `pendente`/`confirmada`, com **12 h** de antecedência; revalida tudo e recalcula o valor |
| Atualizar status | `PATCH /api/reservas/:id` `{ status: "confirmada" }` | o atleta confirma presença; demais status (check-in, conclusão, não compareceu) ficam para funcionário/administrador |
| Cancelar | `DELETE /api/reservas/:id` `{ motivo? }` | só `pendente`/`confirmada`, com **12 h** de antecedência (US06); grava `cancelada_em` e `motivo_cancelamento` |

Disponibilidade (US04): `GET /api/quadras/:id/disponibilidade?data=AAAA-MM-DD` devolve horário de funcionamento e intervalos ocupados
(reservas e `bloqueio_horario`), sem expor quem reservou. A tela monta a grade de horários livres a partir disso.

**Concorrência (risco R3):** a checagem de conflito e a gravação acontecem na mesma transação `BEGIN IMMEDIATE`; se outra pessoa
pegar o horário no meio do caminho, a API responde `409` e a tela recarrega a grade.

## Funcionários (administrador)
1. O administrador abre **Configurações › Funcionários**, clica em **Novo funcionário** e informa só o e-mail (vira um convite).
2. O funcionário abre `/cadastro#funcionario` (link com botão "Copiar link" na própria tela), informa o e-mail convidado,
   o sistema confirma o convite e mostra o nome da arena; ele completa nome, telefone e senha (mínimo 8) e a conta é criada
   com perfil `funcionario`, ligada à arena.
3. Na lista o administrador vê ativos, inativos e convites aguardando cadastro; pode **inativar/ativar** uma conta e
   **cancelar** um convite pendente. Funcionário inativo não entra, e a sessão aberta dele cai na próxima ação.
4. **Editar (US20):** no lápis de cada linha, o administrador altera nome, e-mail e telefone do funcionário (o e-mail é o
   login, então precisa continuar único; a senha não muda) ou corrige o e-mail de um convite ainda não usado.

Regras: um e-mail só pode ser convidado por uma arena; e-mail que já tem conta não pode ser convidado; e-mail convidado não
consegue se cadastrar como atleta ou administrador (a aba Atleta avisa e oferece "Cadastrar como funcionário").

| Método e rota | Uso |
|---|---|
| `GET /api/admin/funcionarios` | contas e convites pendentes da arena |
| `POST /api/admin/funcionarios` `{ email }` | cria o convite |
| `PUT /api/admin/funcionarios/:id` `{ nome, email, telefone }` | edita os dados do funcionário |
| `PATCH /api/admin/funcionarios/:id/status` `{ ativo }` | ativa/inativa a conta |
| `PUT /api/admin/convites/:id` `{ email }` | corrige o e-mail de um convite pendente |
| `DELETE /api/admin/convites/:id` | cancela um convite pendente |
| `GET /api/auth/convite?email=` | (público) o e-mail tem convite? Devolve só o nome da arena |
| `POST /api/auth/register` `{ tipo: "funcionario", ... }` | cria a conta usando o convite |

## Reservas da arena (administrador) — US18
`/admin/reservas` usa a mesma gestão da equipe (as rotas `/api/equipe/*` aceitam funcionário e administrador, sempre só da
própria arena), sem o painel de check-in do dia e com o resumo do período (reservas, ocupação, valor previsto):
- **Consultar:** calendário (dia, semana, mês) ou **Lista** — todos os aluguéis do período, inclusive cancelados e faltas, com
  busca por cliente (nome, e-mail ou telefone), filtro de situação, quadra e modalidade, e total do período.
- **Editar e gerenciar:** no detalhe da reserva, confirmar, alterar quadra/data/horário/duração, cancelar com motivo, marcar falta,
  check-in/check-out e registrar ocorrência; criar reserva no balcão e bloquear horários.

A Lista também aparece na tela do funcionário. `GET /api/equipe/reservas?inicio=&dias=` devolve os aluguéis do período em todas as situações.

## Reservas da equipe (funcionário) — Épico 4
Tela `/equipe/reservas`, sempre restrita à arena do funcionário:
- **Próximos check-ins** (reservas de hoje sem check-in, com aviso de atraso) e **Em quadra agora** (com check-out), atualizados a cada minuto.
- **Agenda** igual à do administrador (dia/semana/mês, filtros de quadra e modalidade), abrindo em **Dia**. Clicar num horário livre abre a
  nova reserva já preenchida; clicar numa reserva abre o detalhe; clicar num bloqueio permite removê-lo.
- **Nova reserva no balcão (US11):** busca o cliente por nome, e-mail ou telefone, ou **cadastra um novo cliente (US12)** ali mesmo.
  Entra como `confirmada`, origem `balcao`. No balcão vale a hora em andamento (cliente que chegou agora).
- **Gerenciar aluguel (US13):** confirmar, alterar quadra/data/horário/duração (sem a regra de 12 h do atleta), marcar "não compareceu"
  (após o início, sem check-in) e cancelar com motivo (o atleta vê "Cancelada pela arena: motivo").
- **Check-in/check-out (US14):** check-in liberado 30 min antes do início até o fim do horário (status `em_andamento`); check-out conclui.
- **Bloquear horário (US15):** quadra, data, das/até (horas cheias), motivo (manutenção, evento, outro) e descrição. Recusa se houver reserva no período.
- **Ocorrências (US16):** tipo (dano/equipamento, atraso, acidente/lesão, conduta, outro) e descrição, com data e quem registrou.

| Método e rota | Uso |
|---|---|
| `GET /api/equipe/agenda?inicio=&dias=` | agenda da arena (com check-in, check-out e nº de ocorrências) |
| `GET /api/equipe/clientes?q=` · `POST /api/equipe/clientes` | buscar / cadastrar cliente no balcão |
| `GET /api/equipe/reservas/:id` | detalhe com ocorrências e ações permitidas |
| `POST /api/equipe/reservas` | reserva no balcão |
| `PATCH /api/equipe/reservas/:id` | alterar dados e/ou `status: confirmada \| nao_compareceu` |
| `DELETE /api/equipe/reservas/:id` `{ motivo }` | cancelar |
| `POST /api/equipe/reservas/:id/checkin` · `/checkout` | check-in / check-out |
| `POST /api/equipe/reservas/:id/ocorrencias` | registrar ocorrência |
| `POST /api/equipe/bloqueios` · `DELETE /api/equipe/bloqueios/:id` | bloquear / desbloquear |

Cliente cadastrado no balcão recebe um e-mail de boas-vindas com link para criar a senha (veja "E-mails").

## Dashboard administrativo — US17
`/admin/dashboard` (tela inicial do administrador), com seletor de período (últimos 7 dias, últimos 30 dias, este mês,
mês passado, últimos 90 dias) e comparação com o período anterior de mesmo tamanho:
- **Valores movimentados** (soma dos aluguéis válidos do período, com quanto já foi realizado), **total de aluguéis**
  (ticket médio, online × balcão), **taxa de ocupação** (horas reservadas ÷ horas de funcionamento das quadras ativas) e
  **taxa de cancelamento** (canceladas ÷ todas as reservas do período, com o número de faltas).
- **Demanda por horário** (horários de pico em destaque), **modalidades** (participação e valor), **valores por dia**,
  **ocupação por quadra** e **atividades recentes** (novas reservas, cancelamentos e check-ins).
- Cada gráfico tem dica ao passar o mouse e "Ver dados em tabela". Aluguel válido = pendente, confirmado, em quadra ou concluído.

`GET /api/admin/dashboard?periodo=7d|30d|mes|mes_passado|90d` devolve todos os números já agregados (é também a entrada
da análise com IA, US21/US22). Inclui também a média de aluguéis por dia da semana (`porDiaSemana`).

## Análise com IA — US21 e US22 (Ollama, local)
No dashboard, o bloco **Análise com IA** gera, para o período escolhido: um resumo, 3–4 **indicadores em destaque**
(com o motivo), 4–6 **insights** (alerta, oportunidade, tendência ou destaque, com prioridade, sugestão do que fazer e
"Por que?" mostrando os dados usados) e o **dashboard montado pela IA** (ela escolhe 3–4 gráficos do catálogo do sistema,
em ordem de importância, com título e o que observar).

**Como a IA é usada** (`src/ia.js`):
1. O sistema calcula os indicadores no banco (os mesmos do dashboard) e monta uma lista de **fatos** (id, descrição,
   valor). Só vão números agregados; nenhum nome, e-mail ou telefone de cliente.
2. Os fatos são enviados a um **modelo pré-treinado rodando localmente no Ollama** (nada sai do computador). A resposta é
   obrigada a seguir um JSON Schema (`format` da API do Ollama): os ids de fatos e de gráficos só podem ser os do sistema.
3. O servidor **confere** a resposta: o valor de cada indicador citado é comparado com o calculado; números escritos nos
   insights que não existem nos fatos são sinalizados na tela; insight sem evidência é descartado.
4. Tudo é gravado em `analise_ia` (dados enviados e resposta), `indicador_dashboard` (valor do sistema × valor citado
   pela IA) e `insight_ia`.
5. Se o Ollama estiver desligado, sem o modelo ou falhar, a análise é feita **por regras fixas** (mesmo formato), com aviso.

**Instalar a IA local (uma vez):**
1. Baixe e instale o Ollama: https://ollama.com/download (ele fica rodando em segundo plano).
2. Baixe o modelo: `ollama pull gemma4:e4b` (cerca de 10 GB; PC com 8 GB de RAM ou mais).
   Em computador mais fraco: `ollama pull gemma4:e2b` e no `.env` use `OLLAMA_MODEL=gemma4:e2b`.
3. Inicie o Arena+ normalmente. No dashboard deve aparecer "IA local conectada".

Variáveis (`.env`): `OLLAMA_URL` (padrão `http://localhost:11434`), `OLLAMA_MODEL` (padrão `gemma4:e4b`) e
`OLLAMA_TIMEOUT_MS` (padrão 180000). Sem placa de vídeo, uma análise pode levar de 30 s a 2 min.

API (só administrador): `GET /api/admin/ia/status` (Ollama ligado? modelo instalado?),
`GET /api/admin/ia/analises/ultima?periodo=` (última análise do período) e `POST /api/admin/ia/analises`
`{ "periodo": "mes_passado" }` (gera uma nova; uma por vez por arena).

## Assistente da arena (chat com IA) — administrador
Botão redondo no canto inferior direito de todas as telas do administrador. Abre um chat para perguntar sobre o que
aconteceu na arena, por exemplo: "Houve alguma ocorrência nas reservas de ontem?" ou "Algum cliente pediu para fazer
uma confraternização na arena?" (`src/ia-assistente.js` e `public/js/ia-chat.js`).
1. A pergunta define o **período** consultado: hoje, ontem, anteontem, amanhã, esta semana, semana passada, próxima
   semana, este mês, mês passado, "últimos N dias", datas (`12/11`, `de 10/11 a 15/11`) ou nome do mês. Sem período:
   últimos 30 dias e próximos 7. Pergunta de continuação ("e anteontem?") herda o período da conversa.
2. O servidor busca, só da arena do administrador, as **reservas** (cliente, quadra, situação, check-in, motivo de
   cancelamento), **ocorrências**, **bloqueios** e **mensagens** entre clientes e arena desse período.
3. Esses dados vão para o modelo local no Ollama com a regra de responder só com base neles; a resposta aparece
   enquanto é escrita (streaming). Embaixo de cada resposta: quantos registros foram consultados e o período.
4. Sem Ollama, o assistente faz uma busca simples (ocorrências, cancelamentos, faltas e mensagens com as palavras da
   pergunta) e mostra os registros encontrados.
A conversa fica guardada só na aba do navegador (some ao fechar). API: `POST /api/admin/ia/assistente`
`{ "mensagens": [{ "role": "user", "content": "..." }] }` → resposta em NDJSON (`meta`, `texto`, `fim`).

## Mensagens — Épico 3 (US08, US10)
- **Uma conversa por cliente e arena.** O cliente abre pelo botão "Nova conversa" (escolhe a arena) ou pelo link
  "Falar com a arena sobre esta reserva" no card da reserva; nesse caso a conversa mostra a reserva no topo.
- **A equipe inteira da arena atende:** funcionários e administrador veem as mesmas conversas, com filtros Todas / Não lidas /
  Aguardando, busca por cliente ou atendente e há quanto tempo o cliente espera resposta.
- **Nome de quem respondeu:** o cliente vê o primeiro nome da pessoa da arena acima de cada resposta (ex.: **João** — "Sim, temos sim").
  A equipe vê nome completo e perfil ("João Pereira · Funcionário"), então o administrador sabe quem atendeu.
- **Supervisão (US10):** o administrador vê indicadores (tempo médio de resposta, conversas, aguardando resposta, aguardando há
  mais de 15 min) e pode responder. Só abrir a conversa não a marca como lida para a equipe; responder marca.
- **Leitura:** ✓ enviada, ✓✓ lida pelo outro lado. A tela atualiza sozinha (conversa aberta a cada 4 s, lista a cada 12 s).
- **Retenção:** mensagens com mais de 30 dias são apagadas automaticamente (ao iniciar o servidor e depois de hora em hora);
  conversas que ficam sem mensagens também são removidas. Ajuste com `MENSAGENS_RETENCAO_DIAS` no `.env`.
- Anexos (como o PDF do protótipo) ficaram de fora desta entrega; só texto, até 1000 caracteres.

| Método e rota | Uso |
|---|---|
| `GET /api/mensagens/resumo` | número para o menu |
| `GET /api/mensagens/conversas` | conversas do cliente, ou da arena (equipe) com indicadores |
| `POST /api/mensagens/conversas` `{ arenaId, reservaId? }` | cliente abre/retoma a conversa com a arena |
| `GET /api/mensagens/conversas/:id` | mensagens (marca como lidas as do outro lado, exceto na supervisão do administrador) |
| `POST /api/mensagens/conversas/:id` `{ texto }` | envia mensagem |

## E-mails: recuperação de senha (US03) e notificações (US09)
**Envio** (`src/email.js`): com `SMTP_HOST` no `.env`, os e-mails são enviados de verdade pelo Nodemailer (ex.: Gmail
com senha de app; veja `.env.example`). Sem SMTP, nada é enviado: cada e-mail é gravado em `data/emails` e aparece na
**caixa de saída local** em `http://localhost:3000/dev/emails` (só fora de produção), o que permite demonstrar tudo sem
conta de e-mail. Todo envio fica registrado em `notificacao_email` com o resultado (`enviado` ou `falhou` e o erro).
O envio é feito em segundo plano: se o e-mail falhar, a reserva continua valendo.

**Recuperação de senha** (`/recuperar-senha`, link "Esqueceu a senha?" no login):
1. A pessoa informa o e-mail. A resposta é sempre a mesma, exista ou não a conta (não revela e-mails cadastrados).
2. O e-mail traz um link com um token aleatório; no banco (`token_recuperacao_senha`) fica só o hash SHA-256 do token,
   válido por **1 hora** e de **uso único** (pedir de novo invalida o link anterior).
3. Em `/redefinir-senha` a pessoa cria a nova senha (mínimo 6 caracteres para atleta e 8 para equipe), entra direto no
   sistema e recebe um e-mail avisando que a senha foi alterada.
4. Cliente cadastrado no balcão recebe um e-mail de **boas-vindas** com link (válido por 7 dias) para criar a senha.
Limites de tentativas: 5 pedidos de link e 10 trocas de senha a cada 15 minutos.

**Notificações para o atleta** (`src/notificacoes.js`):
| Quando | E-mail |
|---|---|
| Reserva feita pelo site | Reserva registrada (informa quando abre a confirmação de presença) |
| Atleta confirma presença, equipe confirma ou reserva feita no balcão | Reserva confirmada |
| Check-in no balcão | Sua partida começou |
| Reserva alterada (pelo atleta ou pela arena) | Reserva alterada (mostra o horário anterior) |
| Reserva cancelada (pelo atleta ou pela arena) | Reserva cancelada (com o motivo) |
| Equipe registra ocorrência | Ocorrência registrada (tipo e descrição) |
| `LEMBRETE_HORAS_ANTES` antes do jogo (padrão 24 h; verificado a cada 5 min) | Lembrete (pede confirmação se ainda pendente) |
Reservas feitas em cima da hora (menos de 2 h antes) não recebem lembrete, e cada reserva recebe no máximo um.

## Banco
Tabelas da modelagem (seção 7 do documento): `usuario`, `modalidade`, `quadra`, `quadra_modalidade`, `reserva`, `bloqueio_horario`.
Acrescentados: `quadra.arena_id` e `usuario.arena_id` (arena do funcionário) e a tabela `convite_funcionario`
(`arena_id`, `email` único, `criado_em`, `usado_em`, `usuario_id`), e as tabelas `checkin_checkout`, `ocorrencia`, `conversa` e `mensagem` da modelagem (em `conversa` foi acrescentado `arena_id`,
e `funcionario_id` guarda quem respondeu por último). Bancos antigos são atualizados ao iniciar o servidor.
Datas são gravadas no horário local da arena (`ARENA_TZ`, padrão `America/Sao_Paulo`) como texto `AAAA-MM-DD HH:MM`.
E-mails (US03/US09): `token_recuperacao_senha` (`usuario_id`, `token_hash`, `expira_em`, `usado_em`, `criado_em`) e
`notificacao_email` (`usuario_id`, `reserva_id`, `tipo`, `assunto`, `status_envio`, `tentativas`, `erro`, `criada_em`, `enviada_em`).
IA (US21/US22): `analise_ia`, `indicador_dashboard` e `insight_ia` (em `insight_ia` foram acrescentados `tipo`,
`prioridade`, `sugestao` e `evidencias`).
Modalidades iniciais: Futebol Society, Futsal, Vôlei, Vôlei de Praia, Beach Tennis, Futevôlei, Tênis, Padel, Basquete.

## Autenticação — API
| Método | Rota | Resposta |
|---|---|---|
| POST | `/api/auth/register` | `201` usuário + cookie · `400` `{erros:{campo:msg}}` · `409` e-mail já cadastrado |
| POST | `/api/auth/login` | `200` usuário + cookie · `400` campos vazios · `401` credenciais inválidas · `403` conta desativada · `429` muitas tentativas |
| POST | `/api/auth/logout` | `204` |
| GET | `/api/auth/me` | `200` usuário + tela inicial do perfil · `401` sem sessão |

## Segurança
bcrypt (custo 12) · JWT em cookie `HttpOnly` + `SameSite=Lax` (+ `Secure` em produção) · sessão revalidada no banco a cada
requisição · controle de acesso por perfil em todas as rotas de quadras/reservas · atleta só acessa as próprias reservas ·
rate limit no login e no cadastro · Helmet (CSP sem scripts inline) · validação sempre no servidor · conteúdo digitado pelo
usuário é inserido na tela como texto, nunca como HTML.
