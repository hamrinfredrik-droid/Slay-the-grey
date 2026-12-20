# Slay-the-grey Companion

A hobby paint rack: your paints, colour triads, schemes and shopping list, for miniature painting.

This repository holds only the app. Your catalogue, swatch photos and saved data live in a separate **private** repository and are read with your own GitHub token, so the public site shows nothing without it.

## Kom igång (en gång)

### 1. Slå på GitHub Pages
1. Öppna det här arkivet på GitHub → **Settings** → **Pages**.
2. Under *Build and deployment*: Source **Deploy from a branch**, Branch **main**, mapp **/ (root)** → **Save**.
3. Efter någon minut finns appen på **https://hamrinfredrik-droid.github.io/Slay-the-grey/**

### 2. Skapa en token som bara når dataarkivet
1. Gå till **https://github.com/settings/personal-access-tokens/new** (Fine-grained token).
2. *Token name*: `Slay-the-grey`. *Expiration*: välj gärna 1 år (du får ett mejl innan den går ut).
3. *Repository access*: **Only select repositories** → välj **slay-the-grey-data**.
4. *Permissions* → *Repository permissions* → **Contents: Read and write**. (Metadata: Read-only läggs till av sig själv.) Inget annat behövs.
5. **Generate token** och kopiera den (den börjar med `github_pat_`). Den visas bara en gång.

Behandla token som ett lösenord. Den kan bara läsa och skriva i ditt dataarkiv, inget annat.

### 3. Logga in på dator och mobil
1. Öppna appens adress och klistra in din token. Den sparas bara i den webbläsaren.
2. **Mobil:** iPhone: Safari → Dela → *Lägg till på hemskärmen*. Android: Chrome → ⋮ → *Lägg till på startskärmen*.

Klart. Ändringar sparas i dataarkivet (en commit per ändring) och syns på dina andra enheter inom en minut, eller direkt när du öppnar appen igen.

## Bra att veta
- **Utan nät:** ändringar köas i webbläsaren och skickas när du är online igen. Raden längst ner i appen visar status.
- **Två enheter samtidigt:** ändringar slås ihop per färg/schema, så inget skrivs över.
- **Backup:** varje sparning är en commit i `slay-the-grey-data`, så du kan alltid gå tillbaka i historiken.
- **Byta eller logga ut:** *GitHub settings* längst ner i appen.
- **Läsa etiketter med kameran** (Scan → foto av etiketten) använder Claude och fungerar bara i claude.ai-versionen. Streckkodsskanning fungerar här som vanligt.

## Files
| File | What |
|---|---|
| `index.html` | The app |
| `gh-store.js` | Storage through the private data repository (GitHub API) |
| `manifest.webmanifest`, `icon-*.png` | Home-screen app |
