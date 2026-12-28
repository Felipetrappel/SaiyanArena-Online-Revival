# Contas do Saiyan Arena

Este Worker hospeda as contas online do jogo. O cliente Android também permite escolher uma conta local separada. O progresso e os mapas continuam no aparelho. A API de contas não substitui o servidor de partidas uLink.

## Publicação

O projeto Workers Builds usa este diretório como raiz no repositório SaiyanArena-Online-Revival. A configuração de produção está em `wrangler.toml`. A migração `arena-accounts-v1` cria a classe SQLite de Durable Objects. Preserve o nome da classe, o identificador da migração e o prefixo de normalização v1 em futuras atualizações.

Verifique [o estado da API](https://saiyan-arena-online-revival.saiyanlegends.workers.dev/health) após publicar. O campo `accounts` deve valer `v1`.

## API

| Método | Caminho | Uso |
| --- | --- | --- |
| GET | /health | Estado e versão do serviço |
| POST | /v1/register | Cria o cadastro e abre uma sessão |
| POST | /v1/login | Valida as credenciais e abre uma sessão |
| GET | /v1/me | Retorna a identidade da sessão |
| POST | /v1/logout | Encerra a sessão atual |

As duas primeiras operações de conta aceitam somente `name` e `password` no corpo JSON via HTTPS. O aplicativo compara a confirmação no aparelho. Os nomes têm até 10 unidades UTF-16 após normalização. Maiúsculas e minúsculas compartilham o mesmo cadastro. As senhas têm de 8 a 128 unidades UTF-16.

O servidor valida o nome e guarda um verificador scrypt com um salt aleatório de 24 bytes por conta. A configuração usa N=16384, r=8 e p=5. Cada nome normalizado tem um objeto persistente independente. As sessões expiram em 12 horas, com até quatro por conta. As rotas de sessão usam o cabeçalho Authorization com o esquema Bearer. Não registre corpos de requisição, senhas ou tokens. O servidor limita tentativas por origem e bloqueia temporariamente uma conta após erros repetidos.

## Testes locais

Com Node.js 24 e o Wrangler, execute os comandos em dois terminais neste diretório.

```sh
npx wrangler@4.177.0 dev --local --port 8913
```

```sh
node test/accounts.mjs
```

Os testes usam apenas a interface local. O script cria dados de teste aleatórios na instância de desenvolvimento. Nenhum segredo ou arquivo de banco deve entrar no Git.
