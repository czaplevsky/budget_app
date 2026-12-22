# Koszyki

Osobisty budżet w koszykach z miesięcznymi limitami. Web app na iPhone (Safari → Udostępnij → Do ekranu początkowego).

- Appka: https://czaplevsky.github.io/budget_app/
- Testy matematyki: https://czaplevsky.github.io/budget_app/tests.html
- Dane zostają w telefonie (IndexedDB). Kopia: Ustawienia → Zapisz kopię.
- W repo nie ma żadnych danych osobistych. Koszyki zaczynają od neutralnej listy; swoje dodajesz w appce, z pliku od czatu AI albo z kopii.
- Chmura (opcjonalna): każda osoba ma własne hasło i widzi tylko swoje dane. Rozdzielenia pilnuje baza.

Stack: HTML, CSS, JavaScript (moduły ES), bez frameworka i bez builda. Service worker: network-first, działa offline.
