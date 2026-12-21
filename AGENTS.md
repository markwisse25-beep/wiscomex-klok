# AGENTS.md — Wiscomex Klok

Zelfstandige repository voor de interne inkloktool (PWA) van Wiscomex.

## Regels
- Houd dit project strikt gescheiden van privé-omgevingen en andere repo's.
- Alle tijd- en maandberekeningen draaien deterministisch in `Europe/Amsterdam` (geen AI in de app).
- Rekenregels v1: 60 min automatische pauze per **dag** boven 5u30 (clocked-out tussentijd telt mee als pauze); niet ingeklokt = lege regel (`—`).
- Test wijzigingen met `npm run build && npm test && npm run dry-run-pdf`.
- `AUTO_EMAIL_ENABLED=false` is een harde noodstop voor automatische mails; test/outbox/onafgeronde maanden krijgen nooit status `SENT`.
