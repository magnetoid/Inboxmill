# Janus, the assistant inside Inboxmill

<img src="screenshots/janus-chat.png" alt="The Janus chat page" width="820" />

Janus is an AI agent you run yourself. Inboxmill has a chat page for it.

1. Run a Janus for this app only (its own `JANUS_HOME` and port, for example 8643) with its API switched on and an `API_SERVER_KEY`.
2. In Inboxmill, open **Settings**, **Agent and API access**, and create a key with "Read and prepare". Add Inboxmill to that Janus as an MCP server: the address is `https://your-inboxmill/api/mcp`, the key goes in the `Authorization: Bearer` header.
3. In **Settings**, **Janus**, enter where Janus runs and its API key.

The **New filter** dialog under Audience also asks Janus: describe who you want and it fills in the conditions for you to check. For that it gets your sentence and the names of your tags, fields, categories, products, forms, events and saved filters, but no contacts. That conversation is separate from the chat.

Then open **Janus** in the menu and write to it. Your message goes from the Inboxmill server to Janus; the Janus key never reaches the browser. What you write, and what Janus reads, goes to the model your Janus is set up with.

**What Janus can do in the app.** Through the agent tools below it reads everything (contacts, campaigns, flows, forms, reports, shop numbers, predictions), writes campaigns and filters, edits contacts, and builds flows and signup forms. Two things stay with you:

- **Sending.** Janus asks for a send and you approve it. A contact Janus adds or tags does not start a flow.
- **Switching on.** A flow or form Janus built stays off until you turn it on. A flow Janus changed carries a note on its page until you do. Janus can pause a live flow or form, never start one.

- **Connections.** Janus can ask to connect or change the mail provider, the Twilio account or the shop. The request shows up on Home and under **Settings → Waiting for your approval** with what would change; the password or secret that came with it is stored encrypted and never shown. Nothing changes until you approve it, and you can decline with a reason Janus can read. Revoking a key declines what it asked for.

Janus can see what is connected in Settings (never a key or password) and set the quiet-hours time zone. Agent and API keys are made and revoked only by you.

**Running Janus with Docker.** `docker-compose.janus.yml` adds a Janus container next to the app; the steps are at the top of that file. Tried on 2026-12-07 on a Linux server with all containers (app, worker, database, Janus) and a scripted stand-in for the model: Janus started with these settings, got Inboxmill's 42 tools, refused a wrong key, used a tool when asked in the chat, and the answer came back in the chat. The Janus image was one built from Janus's Dockerfile two weeks earlier, not a fresh build. A real model has not been tried. If the chat says Janus finished without saying anything, Janus has no working model; set one up in Janus.

**Full control of code and database (off by default).** `deploy/janus/config.example.yaml` has a marked block that also gives Janus a terminal and file access in the Inboxmill folder, and the compose file has two marked lines for the folder and the database address. With those on, Janus can change the code and read, change or delete any data directly. None of that passes through Inboxmill's rules: no approval, no activity record. Switch it on only for a Janus that only you can talk to, and keep a database backup. Tried the same way on 2026-12-07: with the block on, Janus read a file in its folder and counted contacts straight from the database. It needs the `terminal` lines in that block, and a database program such as `psql` inside the Janus container (Janus's image does not have one).

---

[Back to the README](../README.md)
