## What and why

## Testing
- [ ] `node --test tests/*.test.mjs`
- [ ] `node tests/typecheck.mjs` (`main.js` changes)
- [ ] `python3 -I tests/kwin/scenarios.py` (screens, reveal, drop or tile changes)
- [ ] `QT_QPA_PLATFORM=offscreen /opt/kso-tools/bin/python3 -I tests/config_ui_load.py` (settings page changes: `main.xml`, `config.ui`; the form loads and every setting has its widget; `tests/settings.test.mjs` compares keys and defaults with `main.qml`)
- [ ] A behaviour fix comes with a test that fails without it (mutation check)
- [ ] Tried in a real Plasma session (version: )

## Docs
- [ ] `CHANGELOG.md` `[Unreleased]` for user-visible changes
- [ ] README / `docs/architecture.md` / `docs/kwin-notes.md` updated if behaviour, settings or KWin facts changed
