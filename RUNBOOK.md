# RUNBOOK — Wiscomex Klok

1. **Doel:** Simpele inklok-PWA voor Wiscomex (werk-pc + telefoon synchroon), 08:05 telefoonmelding en maandelijks PDF-overzicht richting Rinus.
2. **Hosting & opslag:** Node 22 op Render Free (EU Frankfurt) + Turso cloud-SQLite (`TURSO_DATABASE_URL`, verplicht op Render). Wekker via `cron-job.org` (ma–vr 07:55, 08:05, 08:10 + 1e van de maand 06:55, 07:05, tijdzone Amsterdam) op `/api/cron/tick` met header `x-cron-secret`.
3. **Secrets:** `ADMIN_TOKEN` (alleen letters/cijfers, geen `/`), `CRON_SECRET`, `TURSO_AUTH_TOKEN` en optioneel `RESEND_API_KEY` staan uitsluitend in Render Environment (nooit in git).
4. **Noodstop (kill-switch):** Zet `AUTO_EMAIL_ENABLED=false` in Render Environment — blokkeert hard alle automatische e-mails.
5. **Back-up & testdata wissen:** Turso bewaart automatische point-in-time back-ups; test-uren wis je veilig met de knop **Test-uren wissen** op `/admin/<ADMIN_TOKEN>` (medewerkers, links en meldingen blijven intact). Eigenaar: Mark Wisse (back-up: Rinus Wisse).
