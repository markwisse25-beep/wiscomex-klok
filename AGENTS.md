# AGENTS.md — Wiscomex Klok

Zelfstandige repository voor de interne inkloktool (PWA) van Wiscomex.

## Regels
- Houd dit project strikt gescheiden van privé-omgevingen en andere repo's.
- Alle tijd- en weekberekeningen draaien deterministisch in `Europe/Amsterdam` (geen AI in de app).
- Rekenregels v1: 40 uur/week standaard, 60 min automatische pauze bij bruto > 5,5 uur (≤ 5,5u = 0 min), niet ingeklokt = lege regel in overzicht.
- Test wijzigingen met `npm test` en `npm run build` vóór oplevering.
- Verstuur nooit live e-mails naar Rinus zonder expliciet akkoord (`AUTO_EMAIL_ENABLED=false` is de veilige standaard).
