# Het Grote Kerstrad 3D

Een feestelijk en nagelbijtend spannend 3D Kerstrad voor kerstpakjes-trekkingen, gebouwd met TypeScript, Three.js, Vite en 100% procedurele Web Audio.

## Kenmerken

- **Winterwonderland in 3D**: Middernachtelijke kerstnacht met noorderlicht (GLSL), 1.800+ fonkelende sterren, vallende sneeuw met draaikolk-effect, verlichte kerstbomen, lantaarns en zwaaiende theater-spotlights met HDR bloom.
- **Luxe 3D Kerstrad & Fysieke Wijzer**: Mahonie-en-messing rad met 40 geanimeerde kermislampjes, koperen pinnen, hoge-resolutie namenweergave (2 tot 36+ deelnemers) en een veerbelaste 12-uur wijzer die realistisch doorbuigt en trilt.
- **Nagelbijtende Multi-Act Draai & Camera Fly-Bys**:
  - Keuze uit 3 spanningsduren: **Spannend (16s)**, **Nagelbijtend (21s)** of **Extreem (26s)**.
  - Vloeiende 2,75s orkestrale "Get Ready!" aftelling, dramatische camera fly-bys en een extreme close-up op de wijzer.
  - Onvoorspelbare eindsprint: het rad kan op de valreep over de laatste pin wippen (**Op de valreep!**) of net blijven hangen tegen de pin (**Net blijven hangen!**).
- **3D Vuurwerk & Kerstpakje Opendoen**: Spectaculair 3D vuurwerk, metallic confetti en een 3D kerstpakje op het podium dat trillend openklapt met een gouden lichtstraal en opstijgende kerstster.
- **Volledig Spelbeheer**:
  - Deelnemers een voor een toevoegen, in bulk plakken, inline hernoemen, husselen en bewaren in `localStorage`.
  - Overzicht van alle uitgepakte pakjes, automatische ondersteuning voor de laatste overblijvende speler en een directe **Reset spel** knop.
- **100% Procedurele Web Audio**: Geen externe geluidsbestanden nodig. Volledig gesynthetiseerde orkest-intro, hout-en-messing pintikken, opbouwende hartslag, vuurwerk, fanfare en volumeregeling.

## Lokaal starten

Vereist Node.js (v18+).

```bash
npm install
npm run dev
```

Open daarna [http://localhost:5173](http://localhost:5173) in je browser.

### Productiebuild maken

```bash
npm run build
npm run preview
```

## Sneltoetsen

| Toets | Actie |
| --- | --- |
| `Spatie` / `Enter` | Start het kerstrad (in de lobby) of maak het kerstpakje open |
| `M` | Geluid dempen / opnieuw aanzetten |
| `F` | Volledig scherm aan / uit |
| `Esc` | Deelnemerspaneel tonen / verbergen of overzicht sluiten |
| `A` *(host-toets)* | Laat het rad tijdens het draaien onverwacht van de houder ontsporen voor een automatische herdraai |
