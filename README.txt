OPEN 3 — Telegram Mini App starter project

LOCAL PREVIEW
1. Open this folder in VS Code.
2. Terminal -> New Terminal.
3. Run: npm.cmd install
4. Run: npm.cmd start
5. Open http://localhost:3000

TELEGRAM SETUP
1. Create a bot with @BotFather and copy its token.
2. Copy .env.example to .env and add BOT_TOKEN and BOT_USERNAME.
3. Deploy this project to a public HTTPS host.
4. Set the Web App URL in BotFather / Bot settings / Menu Button.
5. Open the Mini App from the bot in Telegram.

IMPORTANT
- Local preview uses a demo player. Production mode requires valid Telegram initData.
- This starter persists player and round data in data.json.
- Telegram Stars invoice creation is wired, but payment confirmation/webhook handling
  and granting purchased attempts must be completed before accepting real payments.
- Do not deploy with real payments until payment verification is implemented and tested.
- Configure a persistent disk for data.json on your hosting provider.
