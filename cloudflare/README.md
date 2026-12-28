# Saiyan Arena · Contas e partidas

Este Worker hospeda as contas online do jogo. O cliente Android também permite escolher uma conta local separada. O progresso e os mapas continuam no aparelho. A partir da versão 58.11, as partidas usam um novo protocolo WebSocket. O protocolo uLink do APK antigo não é compatível.

## Publicação

O projeto Workers Builds usa este diretório como raiz no repositório SaiyanArena-Online-Revival. A configuração de produção está em `wrangler.toml`. A migração `arena-accounts-v1` cria a classe SQLite de Durable Objects. Preserve o nome da classe, o identificador da migração e o prefixo de normalização v1 em futuras atualizações.

Verifique [o estado da API](https://saiyan-arena-online-revival.saiyanlegends.workers.dev/health) após publicar. Confira também [os três canais](https://saiyan-arena-online-revival.saiyanlegends.workers.dev/v1/servers). A migração adicional `arena-worlds-v1` cria a classe ArenaWorld. Preserve as duas migrações.

## API

| Método | Caminho | Uso |
| --- | --- | --- |
| GET | /v1/servers | Ocupação dos três canais |
| GET | /v1/play/1, /v1/play/2, /v1/play/3 | WebSocket autenticado por Bearer |
| GET | /health | Estado e versão do serviço |
| POST | /v1/register | Cria o cadastro e abre uma sessão |
| POST | /v1/login | Valida as credenciais e abre uma sessão |
| GET | /v1/me | Retorna a identidade da sessão |
| POST | /v1/logout | Encerra a sessão atual |

As duas primeiras operações de conta aceitam somente `name` e `password` no corpo JSON via HTTPS. O aplicativo compara a confirmação no aparelho. Os nomes têm até 10 unidades UTF-16 após normalização. Maiúsculas e minúsculas compartilham o mesmo cadastro. As senhas têm de 8 a 128 unidades UTF-16.

O servidor valida o nome e guarda um verificador scrypt com um salt aleatório de 24 bytes por conta. A configuração usa N=16384, r=8 e p=5. Cada nome normalizado tem um objeto persistente independente. As sessões expiram em 12 horas, com até quatro por conta. As rotas de sessão usam o cabeçalho Authorization com o esquema Bearer. Não registre corpos de requisição, senhas ou tokens. O servidor limita tentativas por origem e bloqueia temporariamente uma conta após erros repetidos.

## Partidas

Cada Brasil é um canal lógico independente. A localização preferencial é a América do Sul. A Cloudflare decide onde cada objeto é executado. O servidor aceita até 20 salas abertas por canal, até seis jogadores por sala e até 160 conexões por canal. As salas só existem na memória e somem quando o último jogador sai ou o serviço reinicia. Uma nova conexão da mesma conta no canal substitui a anterior. As contas são persistentes e separadas do estado temporário de combate.

A conexão recebe `hello` e `list`. O cliente usa `create` com nome, índice do mapa e lutador, ou `join` com identificador interno e lutador. O servidor envia `room` com o elenco e plataformas, depois `s` com o estado a cada dois passos da simulação. O jogador envia `i` com a máscara de botões quando ela muda e durante um toque mantido. A simulação desativa comandos após 800 ms sem entrada. O cliente responde pela manutenção da conexão com `ping` e envia `leave` ao voltar para a lista. O servidor calcula deslocamento, colisões, danos, pontos e retorno ao mapa. O placar vale apenas durante a partida.

A simulação só roda com salas ocupadas. Acompanhe o consumo de Durable Objects, mensagens e duração pelo painel da Cloudflare. Uma publicação pode interromper partidas em andamento.

## Testes locais

Com Node.js 24 e o Wrangler, execute os comandos em dois terminais neste diretório.

```sh
npx wrangler@4.177.0 dev --local --port 8913
```

```sh
node test/accounts.mjs
# Em uma instância local nova, com o pacote ws 8 disponível
node test/rooms.cjs
```

Os testes usam apenas a interface local. O script cria dados de teste aleatórios na instância de desenvolvimento. Nenhum segredo ou arquivo de banco deve entrar no Git.
