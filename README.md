# Planner

Planner personale da aprire ogni giorno, anche su iPhone e iPad come app nella schermata Home.

- **Traguardi**, in alto, collegati da frecce (es. Tirocinio → Laurea → Dottorato).
- **Progress**: i macro-obiettivi attuali. Ognuno apre la sua **to-do list**, con voci che si possono dividere in sotto-voci a piacere, attività con data o ripetizione e la sezione «Attività collegate».
- **Giornata**: le attività del giorno, da spuntare, con sotto-elenco, orario, ripetizione (ogni giorno, settimana, mese o intervallo personalizzato, anche con fine dopo N volte o a una data) e collegamento a un obiettivo. Toccando la data si apre un calendario per saltare a qualsiasi giorno.
- **Settimana**: i tuoi eventi di Google Calendar insieme alle attività del Planner. Con l’interruttore «Salva anche su Google Calendar» l’attività diventa un evento, anche ripetuto.
- **Sincronizzazione**: con Google collegato i dati si salvano in una cartella nascosta del tuo Google Drive, quindi iPhone, iPad e computer vedono le stesse cose. Senza Google restano solo sul dispositivo (dal menu ☰ puoi scaricare e ripristinare un backup).

È una pagina statica (HTML, CSS e JavaScript, senza build), pubblicata con GitHub Pages.

## 1. Pubblicare con GitHub Pages

1. Nel repository: **Settings → Pages**.
2. In «Build and deployment» scegli **Deploy from a branch**, branch `main`, cartella `/ (root)`, e salva.
3. Dopo un minuto il Planner è su `https://darioottolini28.github.io/planner/`.

## 2. Collegare Google (una volta sola, circa 10 minuti, gratis)

1. Apri <https://console.cloud.google.com/> e crea un progetto, per esempio «Planner».
2. **API e servizi → Libreria**: attiva **Google Calendar API** e **Google Drive API**.
3. **Google Auth Platform** (o «Schermata consenso OAuth»):
   - tipo di utenti **Esterno**, nome app «Planner», la tua email come contatto;
   - in **Pubblico / Audience** lascia lo stato **Test** e aggiungi la tua email tra gli **utenti di test**.
4. **Client → Crea client**, tipo **Applicazione web**:
   - **Origini JavaScript autorizzate**: `https://darioottolini28.github.io`
   - **URI di reindirizzamento autorizzati**: `https://darioottolini28.github.io/planner/` (con la barra finale)
5. Copia l’**ID client** (finisce con `.apps.googleusercontent.com`).
6. L’ID client di questo progetto è già scritto in `app.js` (`DEFAULT_CLIENT_ID`): apri il Planner e premi **Collega Google**. Per usarne un altro, incollalo in **☰ → Impostazioni**.

Al primo accesso Google mostra «Google non ha verificato questa app»: è normale per un’app personale in modalità test. Tocca **Avanzate → Vai a Planner** e consenti l’accesso al calendario e ai dati dell’app su Drive.

L’accesso dura circa un’ora. Quando riapri il Planner prova a ricollegarsi da solo; se non riesce, compare il pulsante **Riconnetti Google** (un tocco).

### Permessi richiesti

- `calendar.events`: leggere e creare gli eventi del calendario.
- `calendar.calendarlist.readonly`: sapere quali calendari mostrare e con che colore.
- `drive.appdata`: una cartella nascosta su Drive che vede solo il Planner, dove si salvano i dati. Il Planner non vede gli altri tuoi file.

## 3. Su iPhone e iPad

Apri l’indirizzo in **Safari** → pulsante **Condividi** → **Aggiungi alla schermata Home**. Si apre a tutto schermo come un’app.

Gli eventi creati dal Planner finiscono nel tuo Google Calendar. Se l’account Google è aggiunto all’app **Calendario** di Apple (Impostazioni → Calendario → Account), li vedi anche lì.

## File

- `index.html`: la pagina
- `style.css`: l’aspetto
- `app.js`: tutta la logica (dati, ripetizioni, Google Calendar e Drive)
- `manifest.webmanifest` e le icone: per installarlo come app
