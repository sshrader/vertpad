# Vert Pad

Launch **1 to 3 coins at once** on **Raydium LaunchLab** or **pump.fun**, from your own wallet. One wallet approval covers the batch; each coin succeeds or fails on its own.

Status: first build. **Not yet run against a live network.** Test on devnet before mainnet.

## Run

    npm install
    npm run build     # bundles src/launch.js into dist/launch.js
    npm start         # http://localhost:3000
    npm test          # server tests, no packages needed

## Settings (environment variables)

| Name | Meaning |
|---|---|
| `CLUSTER` | `mainnet`, anything else is devnet |
| `RPC_URL` | private mainnet RPC, kept on the server |
| `DEVNET_RPC_URL` | private devnet RPC, kept on the server and used for launches too; the public one limits sending and can refuse launches |
| `PUBLIC_URL` | the site's https address, used in coin metadata |
| `DATA_DIR` | where launches, images and metadata are kept (`/data` if present) |
| `PLATFORM_ID` | Vert Pad's own LaunchLab platform account (create it on `/admin`) |
| `PLATFORM_WALLET` | receives Vert Pad's share of pump.fun creator fees; pump.fun is off without it |
| `PUMP_PLATFORM_BPS` | that share, in basis points; default 100 (1% of creator fees), at most 1000 |
| `FOUNDER_WALLET` | its mainnet launches open GMGN unless a coin is set to another site; anyone can choose GMGN or Padre per coin under Optional links |
| `ADMIN_TOKEN` | password for `/admin` |
| `TOKEN_CA`, `BLOCKED_WORDS` | optional |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` | turn on AI ideas with Cloudflare Workers AI (free daily allowance) |
| `OPENAI_API_KEY` | turns on AI ideas with OpenAI, used only if the Cloudflare pair is not set |
| `CLOUDFLARE_TEXT_MODEL`, `CLOUDFLARE_IMAGE_MODEL` | default Llama 3.3 70B (fast) and FLUX.1 schnell |
| `AI_DAILY_IDEAS`, `AI_DAILY_LOGOS` | site-wide daily caps, default 300 and 100 |
| `AI_TEXT_MODEL`, `AI_IMAGE_MODEL` | OpenAI models, default `gpt-6-luna` and `gpt-image-2.5-flare` |

## Deploy on Railway

1. Create a Railway project from the `sshrader/vertpad` repo. `railway.json` sets the build, start command and health check.
2. Add a **Volume** mounted at `/data` so launches, images and metadata survive redeploys.
3. Set the variables above. At minimum: `CLUSTER`, `RPC_URL` (and `DEVNET_RPC_URL`), `PUBLIC_URL` (your Railway or custom https address), `ADMIN_TOKEN`.
4. Open `/admin`, press **Create platform** once per network, set `PLATFORM_ID` to the address shown and redeploy.

## Fees

LaunchLab charges a protocol fee, a platform fee and a creator fee on each trade. Without `PLATFORM_ID`, launches use Raydium's own platform and Vert Pad earns nothing. To earn the platform fee, connect your wallet on `/admin`, press **Create platform** (once per network), set `PLATFORM_ID` to the address shown and restart. Creator fees collect in one SOL vault per creator wallet and are claimed on the Creator Fees tab.

**pump.fun** has no platform fee setting. Instead each launch includes a creator fee split: the launcher keeps 99% of the coin's creator fees and `PLATFORM_WALLET` gets 1%. It is 1% of the creator fees, not 1% of trades. It sits in the same transaction as the launch when that fits (long names or links push it into a second transaction, approved at the same time), the pre-signing check (`src/guard-pump.js`) allows no other split, and the server will not list a launch without it. A split coin's fees wait in its own vault until someone presses **Pay out** (Creator Fees tab or `/admin`). The platform wallet's own launches have no split.

pump.fun launches use an address lookup table, which each wallet sets up once.

## How a batch works

1. The wallet signs a free sign-in message; the server opens a launch session for up to 3 coins.
2. Each coin's image and details are saved.
3. The browser builds each launch with the Raydium or pump.fun SDK and checks it (`src/guard.js`, `src/guard-pump.js`): only this coin, and no more SOL than the first buy.
4. Every launch is dry run, then the wallet approves them all together.
5. The server reads each launch from the chain before listing it.
