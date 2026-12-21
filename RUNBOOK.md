# RUNBOOK — Wiscomex Klok

1. **Doel:** Centrale inklok-PWA voor Wiscomex (pc + telefoon synchroon), 08:05 melding bij vergeten inklokken, en maandelijks PDF-urenoverzicht per mail naar Rinus.
2. **Bronnen & opslag:** Node 22 + SQLite WAL-database (`DB_PATH`, standaard `./data/wiscomex-klok.db`), configuratie via `.env` (zie `.env.example`).
3. **Secrets:** `ADMIN_TOKEN`, `SMTP_PASS` en `VAPID_PRIVATE_KEY` staan uitsluitend in `.env` / host-secrets (nooit in git).
4. **Noodstop (kill-switch):** Zet `AUTO_EMAIL_ENABLED=false` in `.env` (of zet de schakelaar uit op `/admin/<ADMIN_TOKEN>`) om alle automatische e-mails direct te stoppen.
5. **Back-up & herstel:** Maak dagelijks een veilige kopie met `sqlite3 data/wiscomex-klok.db ".backup data/backup-$(date +%F).db"`; herstel door de service te stoppen, het `.db`-bestand terug te plaatsen en opnieuw te starten. Eigenaar: Mark Wisse (back-up: Rinus Wisse).
