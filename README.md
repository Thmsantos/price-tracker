# Price Tracker — Sistema Distribuído de Monitoramento e Alerta de Preços

Sistema full-stack orientado a eventos para monitoramento contínuo de preços em e-commerces, com agendamento concorrente seguro, scraping assíncrono desacoplado e disparo automático de alertas quando o valor de um produto atinge ou fica abaixo do preço-alvo configurado pelo usuário.

---

## Arquitetura do Ecossistema

O projeto é dividido em serviços independentes orquestrados via **Docker Compose** em uma rede interna dedicada:

```text
┌──────────────┐      HTTP / REST (JWT)      ┌──────────────────────────────┐
│   web-app    │ ──────────────────────────> │         core-service         │
│ React + Vite │ <────────────────────────── │ Fastify + Drizzle + Postgres │
└──────────────┘                             └──────────────┬───────────────┘
                                                            │  ▲
                                           scrape.requested │  │ scrape.completed
                                                            ▼  │
                                             ┌──────────────────────────────┐
                                             │           RabbitMQ           │
                                             │  (+ Dead Letter Queue: DLQ)  │
                                             └──────────────┬───────────────┘
                                                            │  ▲
                                           scrape.requested │  │ scrape.completed
                                                            ▼  │
                                             ┌──────────────────────────────┐
                                             │        scraper-worker        │
                                             │  Stateless Node.js + Cheerio │
                                             └──────────────────────────────┘
```

### Componentes

1. **`core-service` (Node.js, TypeScript, Fastify, Drizzle ORM, PostgreSQL)**
   - **Autenticação & API:** Registro e login com senha criptografada (`bcryptjs`) e emissão de tokens JWT.
   - **Gestão de Alertas:** CRUD de monitoramentos com validação estrita via Zod, normalização de URLs (`SHA-256`) para desduplicação entre múltiplos usuários e piso obrigatório de **5 minutos** para intervalos de consulta.
   - **Scheduler Concorrente:** Executa periodicamente buscando produtos elegíveis (`next_run_at <= NOW()`) utilizando `SELECT ... FOR UPDATE SKIP LOCKED` para evitar concorrência entre réplicas e publica comandos no RabbitMQ.
   - **Consumer de Resultados:** Consome eventos de retorno, registra a série temporal em `price_history`, atualiza o estado do produto e avalia alertas elegíveis (`currentPrice <= targetPrice`).

2. **`scraper-worker` (Node.js, TypeScript, Cheerio, `amqplib`)**
   - **Stateless e Isolado:** Não possui acesso direto ao PostgreSQL; comunica-se exclusivamente via mensageria.
   - **Controle de Vazão:** Opera com `channel.prefetch(1)` e delay configurável entre requisições para evitar bloqueios por rate limit.
   - **Extração em Cascata:** Coleta título, imagem e preço utilizando estratégias ordenadas: `Schema.org` (JSON-LD), meta tags Open Graph e seletores CSS específicos por domínio.

3. **`web-app` (React, TypeScript, Vite)**
   - **Tela de Login:** Autenticação de usuários e proteção de rotas.
   - **Dashboard Único:** Formulário objetivo com 3 entradas (**Link do produto**, **Preço estimado/alvo** e **Intervalo de consultas** com mínimo de 5 minutos) e listagem em tempo real dos produtos monitorados com status e histórico de preços.

4. **Infraestrutura & Mensageria (`PostgreSQL 16` + `RabbitMQ 3.13`)**
   - Filas duráveis (`scrape.requested`, `scrape.completed`) com roteamento para Dead Letter Queue (`scrape.dlq`) em caso de payloads inválidos ou falhas não recuperáveis.

---

## Stack Tecnológica

| Camada | Tecnologias |
| :--- | :--- |
| **Core Backend** | Node.js 22, TypeScript, Fastify, Zod, Drizzle ORM, PostgreSQL 16 |
| **Worker de Coleta** | Node.js 22, TypeScript, Cheerio, `amqplib`, Zod |
| **Mensageria** | RabbitMQ 3.13 (Management UI habilitada) |
| **Frontend** | React 19, TypeScript, Vite |
| **Infraestrutura** | Docker, Docker Compose, Nginx |

---

## Estrutura do Repositório

```text
price-tracker/
├── docs/
│   └── ARCHITECTURE.md          # Decisões arquiteturais (ADRs), fluxos e contratos
├── services/
│   ├── core-service/            # API REST, Scheduler, Consumer e Schema Drizzle
│   ├── scraper-worker/          # Worker stateless de extração HTML
│   └── web-app/                 # Interface React + Vite
├── docker-compose.yml           # Orquestração completa dos serviços
├── .env.example                 # Template de variáveis de ambiente
└── README.md
```

---

## Como Executar Localmente

### Pré-requisitos
- Docker e Docker Compose instalados
- Node.js 22+ e npm (para execução em modo de desenvolvimento)

### 1. Configuração de Ambiente
```bash
cp .env.example .env
```

### 2. Subir Infraestrutura Base (PostgreSQL + RabbitMQ)
```bash
docker compose up -d postgres rabbitmq
```
- **RabbitMQ Management UI:** `http://localhost:15672` (credenciais padrão: `guest` / `guest`)
- **PostgreSQL:** `localhost:5432`

### 3. Executar Serviços em Desenvolvimento
```bash
# 1. Core Service (instalar, aplicar schema no banco e iniciar)
cd services/core-service
npm install
npm run db:push
npm run dev

# 2. Scraper Worker (em outro terminal)
cd services/scraper-worker
npm install
npm run dev

# 3. Web App (em outro terminal)
cd services/web-app
npm install
npm run dev
```

### 4. Subir Todo o Ecossistema via Docker Compose
```bash
docker compose up --build -d
```
- **Web App:** `http://localhost:5173`
- **Core API Healthcheck:** `http://localhost:3333/health`

---

## Regras de Negócio Principais

- **Intervalo Mínimo:** O intervalo de monitoramento é validado na API e no banco de dados com valor mínimo obrigatório de **5 minutos** (`interval_minutes >= 5`).
- **Desduplicação de Produtos:** URLs são normalizadas (remoção de parâmetros de rastreamento como `utm_*`, `fbclid`, `gclid` e fragmentos) e indexadas via hash `SHA-256`. Caso múltiplos usuários monitorem o mesmo produto, o sistema realiza apenas uma coleta respeitando o menor intervalo ativo entre eles.
- **Precisão Financeira:** Todos os valores monetários são persistidos em **centavos** (`integer`) no PostgreSQL para evitar imprecisões de ponto flutuante.
- **Idempotência de Alertas:** Um alerta ativo muda para `TRIGGERED` assim que `current_price <= target_price`, evitando disparos duplicados enquanto o preço permanecer abaixo do alvo.