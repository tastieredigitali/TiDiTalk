# Tiditalk

**Videoriunioni self-hosted per team e clienti** — WebRTC con SFU mediasoup, sul
tuo server, con Docker. Nessun account per gli ospiti, nessun cloud di terzi, il
tuo marchio.

🌐 Sito: [tastieredigitali.tech/casi-studio/tiditalk](https://tastieredigitali.tech/casi-studio/tiditalk/)

🇬🇧 [Read in English](README.md)

---

## Screenshot

<p align="center"><img src="docs/screenshots/it/01-presenting.webp" alt="Condivisione schermo con annotazioni in diretta (evidenziatore, freccia, testo, penna) sulle slide di chi presenta — vista relatore con i partecipanti a lato" width="100%"></p>
<table>
<tr>
<td width="50%"><img src="docs/screenshots/it/08-home.webp" alt="Home: controllo dispositivi con anteprima della videocamera, livello del microfono e prova delle casse; nuova riunione con il codice stanza generato mentre scrivi"><br><sub>Home: controllo dispositivi con anteprima della videocamera, livello del microfono e prova delle casse; nuova riunione con il codice stanza generato mentre scrivi</sub></td>
<td width="50%"><img src="docs/screenshots/it/03-waiting-room.webp" alt="Sala d'attesa come Google Meet: gli organizzatori ammettono o rifiutano gli ospiti da una scheda, badge sul pulsante Persone"><br><sub>Sala d'attesa come Google Meet: gli organizzatori ammettono o rifiutano gli ospiti da una scheda, badge sul pulsante Persone</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/it/04-call-settings.webp" alt="Impostazioni della chiamata — sezione Stanza: sala d'attesa, blocco della stanza, permessi degli ospiti, silenzia tutti"><br><sub>Impostazioni della chiamata — sezione Stanza: sala d'attesa, blocco della stanza, permessi degli ospiti, silenzia tutti</sub></td>
<td width="50%"><img src="docs/screenshots/it/05-polls.webp" alt="Sondaggi: risultati in diretta, anonimi o con i nomi, si può cambiare voto finché è aperto"><br><sub>Sondaggi: risultati in diretta, anonimi o con i nomi, si può cambiare voto finché è aperto</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/it/06-network.webp" alt="Rete e qualità: grafici di banda, latenza e jitter, perdita pacchetti, una riga per flusso, percorso diretto o TURN"><br><sub>Rete e qualità: grafici di banda, latenza e jitter, perdita pacchetti, una riga per flusso, percorso diretto o TURN</sub></td>
<td width="50%"><img src="docs/screenshots/it/10-end-of-call.webp" alt="Pagina di fine chiamata per gli ospiti: il tuo brand, costellazione dei partecipanti, voto a stelle, scheda contatto"><br><sub>Pagina di fine chiamata per gli ospiti: il tuo brand, costellazione dei partecipanti, voto a stelle, scheda contatto</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/it/08b-plan.webp" alt="Tab Pianifica: le prossime riunioni in calendario, con link d'invito e ingresso con un tocco"><br><sub>Tab Pianifica: le prossime riunioni in calendario, con link d'invito e ingresso con un tocco</sub></td>
<td width="50%"><img src="docs/screenshots/it/09-recent-light.webp" alt="Riunioni recenti: data, durata, chi c'era, badge "in corso", rientro con un tocco"><br><sub>Riunioni recenti: data, durata, chi c'era, badge "in corso", rientro con un tocco</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/it/07-prejoin.webp" alt="Schermata di ingresso per gli ospiti: nome, prova del microfono, casse e videocamera"><br><sub>Schermata di ingresso per gli ospiti: nome, prova del microfono, casse e videocamera</sub></td>
<td width="50%"><img src="docs/screenshots/it/11-login.webp" alt="Pagina di accesso con i dati dell'azienda impostati nel pannello"><br><sub>Pagina di accesso con i dati dell'azienda impostati nel pannello</sub></td>
</tr>
</table>
<p align="center"><img src="docs/screenshots/it/12-mobile.webp" alt="Da telefono: home, condivisione schermo con annotazioni, vista relatore" width="100%"><br><sub>Da telefono: home, condivisione schermo con annotazioni, vista relatore</sub></p>

<sub>Le persone negli screenshot sono illustrazioni inviate a una videocamera finta; tutto il resto è l'interfaccia reale.</sub>

---

## Funzionalità

**Riunioni**
- **Sala d'attesa** come Google Meet: gli ospiti aspettano che un
  organizzatore li ammetta (scheda Ammetti / Rifiuta / Ammetti tutti, attiva
  di default, disattivabile riunione per riunione); gli utenti registrati
  entrano subito; gli ospiti tornano in attesa se l'ultimo organizzatore
  esce. Gli organizzatori possono anche **bloccare la stanza** e rimuovere
  un ospite. Dalla scheda della sala d'attesa gli organizzatori **scrivono a
  chi aspetta** (tre risposte rapide o testo libero) e l'ospite vede anche il
  suo **posto in coda**
- **Pre-ingresso «Pronto a entrare?»**: anteprima grande con il nome e i tasti
  microfono e camera dentro, pillole per microfono, casse e webcam, chi c'è
  già (solo con un link valido) e **altri modi per entrare**: come **secondo
  schermo** (il portatile in sala riunioni senza microfono, casse né camera,
  quindi senza eco; «Torna in chiamata» lo rende un partecipante normale) oppure
  entrando e presentando subito
- **Termina la riunione per tutti**: premendo Esci l'organizzatore sceglie se
  uscire solo lui o chiudere la riunione per tutti, sala d'attesa compresa
- Home con il **controllo completo dei dispositivi** (anteprima videocamera,
  livello del microfono, prova delle casse sull'uscita scelta) — cambiando
  scheda videocamera e microfono non si chiudono e riaprono (si rilasciano
  solo dopo 10 minuti fuori) e gli utenti registrati entrano poi direttamente
  in riunione — più le **riunioni recenti** (data, durata,
  chi c'era, badge "in corso", un tocco per rientrare; le ultime 5, le altre
  con *Mostra altre*) e le prossime in calendario
- **Riunioni pianificate** con inviti via email ed evento `.ics` per il calendario
- Link ospite con scadenza, senza registrazione — funziona nel browser, da
  computer e da telefono
- Vista griglia che **adatta i riquadri allo spazio disponibile** (tutti
  visibili, stessa misura, 16:9, ultima fila centrata) e vista relatore
- **Cambia layout** dal tasto Vista: Automatico, Griglia, In evidenza o Barra
  laterale, numero massimo di riquadri (oltre compare «+N»), **nascondi chi ha
  la videocamera spenta**, il tuo riquadro in griglia, in finestrella
  trascinabile o nascosto — solo per te, salvato nel browser
- Le camere verticali dei telefoni si vedono intere, non tagliate

- **Password della riunione**: si mette quando la pianifichi (anche con il
  generatore), dall'elenco delle riunioni, dall'API esterna o in diretta dalle
  Impostazioni nella stanza. Gli ospiti la scrivono per entrare (o aprono un
  link che la contiene già), gli utenti registrati entrano senza; è nell'email
  d'invito e nell'evento del calendario, e dopo troppi tentativi sbagliati
  l'ospite deve aspettare qualche minuto
- **Riavvio del server senza perdere la chiamata**: quando il server si riavvia
  (un aggiornamento, `docker compose restart`) tutti vedono *Aggiornamento in
  corso* e rientrano da soli appena è di nuovo su, gli ospiti senza ripassare
  dalla sala d'attesa né dalla password

**Presentare**
- Condivisione schermo con **disegno in diretta** sopra lo schermo condiviso:
  penna, evidenziatore, freccia, riquadro, cerchio, **testo**, **gomma** e
  **puntatore laser** col nome di chi indica; "nascondi disegni" solo per te,
  **salva un PNG** dello schermo condiviso con sopra i disegni
- Mentre qualcuno presenta, i partecipanti stanno **in fila sopra lo schermo
  condiviso**, più piccoli quante più persone ci sono
- Chi presenta decide se possono disegnare tutti o solo lui e gli organizzatori
- **La camera di chi presenta dentro lo schermo condiviso**: in un angolo da
  spostare (doppio clic per ingrandirla), affiancata, o nella fila — lo sceglie
  chi guarda, e la registrazione la mostra allo stesso modo
- **Registrazione** locale che include disegni e puntatore laser; uscendo dalla
  stanza si aspetta che il file sia salvato
- **Condividi un video o un audio dal computer**: lo vedono e lo sentono
  tutti, chi presenta ha play, pausa, salto, volume solo per sé e *Riparti
  dall'inizio* (per gli audio una scheda con lo spettro in diretta). Dal menu
  *Presenta ▾* o da Altro
- **Guardate insieme un video di YouTube**: ognuno lo vede da YouTube nel
  proprio browser, tutti allo stesso punto (si riallinea ogni pochi secondi,
  chi entra dopo salta al secondo giusto). Lo comandano chi l'ha condiviso e
  gli organizzatori, a meno che la regola *Tutti possono comandare il video di
  YouTube* sia accesa; ognuno ha il suo volume e il suo muto

**Nella stanza**
- Chat, elenco partecipanti e tasto **Attività** con **sondaggi** (li creano
  gli organizzatori, votano tutti, risultati in diretta, anonimi o con i nomi),
  **timer della riunione** (conto alla rovescia per tutti con l'orologio del
  server, pausa, +1 minuto, suona alla fine) e **domande e risposte** (anche
  anonime, si votano, l'organizzatore le segna «in risposta» e «risposta data»
  e le scarica per Excel)
- **Chat** con **messaggi fissati** (dagli organizzatori, fino a 3),
  **reazioni** su ogni messaggio, **risposta con citazione**, **modifica ed
  elimina per tutti** i propri messaggi, link cliccabili e «… sta scrivendo»
- **Notifiche in basso a sinistra** per ingressi, uscite, chat (rispondi senza
  aprire la chat) e registrazione, con le iniziali della persona e l'orario
- **Zoom sullo schermo condiviso** (− % +, Ctrl + rotellina o pizzico,
  trascina, minimappa) e **apertura in una nuova finestra** per un secondo
  monitor, con i disegni sempre allineati
- **Riquadri che mostrano chi parla**: indicatore della voce con le barrette
  o il microfono barrato, bordo pieno attorno a chi parla e, con la videocamera
  spenta, il colore dell'avatar, un cerchio grande con le iniziali e onde
  quando parla
- **Menu ⋮ sui riquadri e nella lista Persone**: fissa per me o per tutti (fino
  a 3), schermo intero e, per gli organizzatori, silenzia una persona, rimanda
  in sala d'attesa o rimuovi
- **Secondo schermo** dal pre-ingresso, dalla home o da «Altro» nella stanza
- **Telefono**: cinque tasti grandi (microfono, camera, mano, Altro, Esci), il
  resto in «Altro», pulsante della chat flottante e il tuo video in una
  finestrella trascinabile
- **Reazioni in barra** con la tonalità della pelle e tutte le emoji, che
  salgono con il nome di chi le manda e restano qualche secondo sul suo riquadro
- **Mani alzate in coda**: ordine di arrivo nella lista Persone, numero in coda
  sul riquadro, «Abbassa» e «Abbassa tutte»; la mano si abbassa da sola dopo
  qualche secondo che hai parlato
- **Microfono e casse sono comandi separati**: ti muti senza silenziare gli
  altri, oppure silenzi gli altri (`A`) senza toccare il microfono. La ▾ delle
  casse sceglie l'uscita (quella di sistema, se non ne scegli un'altra), mostra
  il livello, fa un suono di prova e può ricollegare l'audio
- **Push-to-talk**: da muto, tieni premuto Spazio per parlare
- **Riduzione rumore avanzata** (rete neurale RNNoise in WebAssembly, gira nel
  browser, nessun dato esce dal computer) e **cancellazione dell'eco**: accese o
  spente di base da Impostazioni → Riunioni, ognuno le cambia per sé dal popup
  del microfono per quella riunione
- Finestra **Rete e qualità**: grafici live di banda, latenza e jitter,
  pacchetti persi, statistiche per flusso, percorso diretto o TURN; gli
  organizzatori vedono anche la sezione **Partecipanti** con la connessione
  di ognuno come la vede il server (qualità, banda, latenza, jitter, perdita,
  diretto o TURN, browser e rete del dispositivo)
- **Pagina di fine chiamata per gli ospiti**: due colonne con il tuo brand,
  costellazione animata dei partecipanti, dati della chiamata, voto a stelle
  facoltativo, scheda contatto e bottoni — oppure reindirizzamento a un tuo URL
  (Impostazioni → Fine chiamata)
- **Finestra mobile** con tutta la riunione (Chrome/Edge): tutti i partecipanti,
  chi parla evidenziato, microfono/camera/mano/esci. Si apre da sola quando
  cambi scheda
- Sfondi virtuali (sfocatura, 56 foto — uffici, case, biblioteche, Italia,
  natura, spazio, astratti, videogiochi — illustrazioni synthwave e pixel art,
  **sfondi animati**, un **video in loop** o una tua immagine), con bordi puliti
  grazie al selfie segmenter di MediaPipe in un Web Worker e sfocatura anche su
  Safari; stili colore ed effetti
  viso (MediaPipe) in un **pannello laterale con anteprima**, da Altro o dal
  pulsante sul proprio riquadro. Gli sfondi più usati sono anche nel **menu ▾
  della videocamera**, e si cambia videocamera con l'effetto acceso
- **411 effetti viso 3D come Meet** (personaggi che copiano le tue espressioni,
  animali col pelo vero e animaletti kawaii, costumi, accessori carini, effetti
  divertenti e di Halloween che reagiscono a sorriso, bocca e sopracciglia,
  parrucche, barbe, cappelli, occhiali, maschere dipinte, scene con la faccia in
  una cornice) che seguono la testa in 3D: MediaPipe Face Landmarker in un Web
  Worker + three.js, tutto servito in locale. Una casella in cima trova un
  effetto per nome in tutte le lingue dell'app, per sezione o semplicemente
  «animali». **Accessori personali**: un logo o uno sticker (PNG) o un modello
  `.glb`, sopra la testa, sulla fronte, sugli occhi, sul naso, sulla bocca o
  sulla guancia. Gli effetti 2D classici restano nella loro scheda e usano lo
  stesso Face Landmarker
- **Finestra Impostazioni della chiamata** a sezioni: dispositivi audio e
  video con **anteprima dal vivo della camera**, regole della stanza
  (organizzatori), qualità registrazione, aspetto, scorciatoie, info — e una
  **casella di ricerca** (frecce + Invio)
- Popup del microfono con **livelli in tempo reale di microfono e casse** e
  interruttore della regolazione automatica del volume; gli organizzatori
  possono **silenziare tutti** o **spegnere il video a tutti** dai menu di
  microfono e videocamera
- **Controllo del microfono**: se il sistema o un'altra app lo silenziano, o
  muore dopo un cambio dispositivo, viene riaperto senza interrompere la chiamata
- Qualità della connessione per ogni riquadro con statistiche, risparmio dati;
  condivisione nativa del link d'invito dal telefono
- **File nella chat** di qualsiasi tipo, fino a 1 GB l'uno (10 GB a riunione,
  tutti e due in `.env`), anteprima delle immagini, trascina e rilascia e barra
  di avanzamento. I file esistono solo per la riunione: si cancellano quando
  escono tutti, quando l'organizzatore la chiude, con *Elimina per tutti* e al
  riavvio del server
- **Messaggi privati** a una persona (anche *Rispondi in privato* da un
  messaggio), **Markdown** (grassetto, corsivo, barrato, codice, elenchi,
  citazioni) e **GIF animate** da una libreria locale (emoji animate Noto,
  scaricate da `setup-gifs.sh` e aggiornate dall'aggiornamento notturno:
  nessun servizio esterno), anche sul proprio riquadro
- **Quiz** nei sondaggi: si segna la risposta giusta, gli ospiti vedono
  risultati e soluzione solo quando l'organizzatore la rivela, classifica per
  punti e velocità, esportazione CSV
- **Volume per persona** dal ⋮ sul suo riquadro (e uno a parte per l'audio
  della sua presentazione), più un **volume della riunione** per tutti nelle
  Impostazioni — solo per te, ricordati su questo dispositivo
- **Inquadratura automatica**: la camera segue il viso, lo tiene al centro e
  si avvicina un po'; gli altri ricevono l'immagine già inquadrata (MediaPipe,
  sul tuo dispositivo)
- **Alza la mano col palmo aperto** verso la camera per un secondo; rifallo
  per abbassarla (spento di base, nelle Impostazioni)
- **I video che non vedi vanno in pausa** (fila che scorre, scheda in secondo
  piano): meno banda e meno processore, ripartono appena tornano in vista
- **Sfondo della riunione** dietro la griglia: sei preimpostati o una tua
  immagine, solo per te
- Tema chiaro e scuro, interfaccia in **italiano, inglese, francese e tedesco**

**Amministrazione**
- Pannello brand: nome, sottotitolo, logo, favicon, colore accento (adattato da
  solo per restare leggibile in entrambi i temi), tema, footer, dati azienda
- Utenti con ruolo **amministratore** e **organizzatore** — dal pannello o da `.env`
- Regole delle stanze: sala d'attesa, condivisione schermo ospiti, permessi di disegno, guida,
  cancellazione dell'eco e riduzione rumore di base
- **Storico della qualità delle chiamate** (Impostazioni → Qualità chiamate):
  ogni partecipante manda un campione ogni 10 secondi (banda, perdite, jitter,
  ritardo, diretto o TURN, cosa limita il video); per ogni chiamata un
  riepilogo per persona, quattro grafici e download CSV / dati grezzi. Si
  tengono `CALLSTATS_DAYS` giorni (30), `CALLSTATS=0` la spegne
- **Sfondo animato delle pagine** scelto dall'amministratore (Impostazioni →
  Brand): forme geometriche, aurora boreale, costellazione, bokeh
  dell'obiettivo, onde di seta, griglia retrò al neon con sole e montagne,
  viaggio tra le stelle o niente, con le sfumature ricavate dal colore accento, su tutte le pagine e,
  più tenue, nella riunione. Leggero: la qualità si adatta da sola al
  dispositivo
- API REST esterna per creare riunioni e link ospite da un CRM
- **Aggiornamenti automatici quotidiani** con email di riepilogo, rollback
  automatico e comandi pronti per tornare indietro

---

## Requisiti

- Un server Linux con **Docker** e il plugin **Docker Compose**
- Un **IP pubblico** e un dominio
- Un reverse proxy con HTTPS e WebSocket (Nginx Proxy Manager, Traefik, Caddy,
  Nginx…)
- `systemd` per gli aggiornamenti pianificati (c'è su Debian/Ubuntu, anche nei
  container LXC); in mancanza si usa `cron`
- Queste porte raggiungibili da internet:

| Porta | Protocollo | Cosa |
|-------|------------|------|
| `PORT` (default 3010) | TCP | Web app — dietro il reverse proxy |
| `RTC_MIN_PORT`–`RTC_MAX_PORT` (default 40000–40400) | UDP + TCP | Media (mediasoup) — **dirette**, non dal proxy |
| 3478 | UDP + TCP | STUN/TURN (coturn) |
| `TURN_MIN_PORT`–`TURN_MAX_PORT` (default 49152–49200) | UDP | Relay TURN |

---

## Installazione

```bash
git clone https://github.com/tastieredigitali/TiDiTalk.git
cd TiDiTalk

# 1. Configurazione
cp .env.template .env
nano .env        # almeno: SERVER_SECRET, BASE_URL, ANNOUNCED_IP, TURN_*, USERS, SMTP_*

# 2. Asset di terze parti del browser, sempre all'ultima versione (MediaPipe
#    Tasks e modelli per effetti viso e sfondi, three.js, RNNoise, dati delle
#    emoji, font dell'interfaccia, immagini emoji, foto degli sfondi da
#    Unsplash, GIF della chat). L'aggiornamento notturno li tiene aggiornati da solo
bash setup-mediapipe.sh
bash setup-rnnoise.sh
bash setup-emoji.sh      # serve Node.js, oppure Docker (un container node usa e getta)
bash setup-fonts.sh
bash setup-effects.sh
bash setup-backgrounds.sh
bash setup-gifs.sh

# 3. Avvio
docker compose up -d --build
docker compose logs -f app

# 4. Aggiornamenti automatici ogni notte (alle 05:00)
bash installa-aggiornamento.sh
```

`SERVER_SECRET` si genera con:

```bash
openssl rand -hex 32
```

`ANNOUNCED_IP` deve essere l'**IP pubblico numerico** del server: mediasoup non
risolve i nomi a dominio. Per un'installazione in italiano metti
`DEFAULT_UI_LANGUAGE=it`: è la lingua delle email quando il browser non ne
dichiara una.

Poi apri `BASE_URL`, entra con un utente di `USERS` e completa la configurazione
da **Impostazioni**.

---

## Utenti e ruoli

| Ruolo | Può |
|-------|-----|
| **admin** | tutto, comprese Impostazioni e gestione utenti |
| **host** | creare, pianificare e condurre riunioni; niente Impostazioni |
| ospite | entrare da un link d'invito, senza account |

**Da `.env`** — creati all'avvio se mancano:

```dotenv
USERS=mario:PasswordRobusta1:Mario Rossi:admin,anna:PasswordRobusta2:Anna:host
USERS_MODE=create   # oppure "sync": .env diventa la fonte di verità
```

Le password possono essere anche hash bcrypt (`$2b$...`; dentro un env file di
compose il `$` si scrive `$$`). Con `USERS_MODE=sync` quegli utenti sono in sola
lettura nel pannello.

**Dal pannello** — Impostazioni → Utenti: *Rendi organizzatore* / *Rendi
amministratore* cambia il ruolo (con `USERS_MODE=create` vale anche per gli
utenti arrivati da `.env`, e il cambio resta dopo un riavvio; scrivi lo stesso
ruolo anche nel `.env`, così un database nuovo li ricrea giusti). Resta sempre
almeno un amministratore.

---

## Cosa sta dove

| Cosa | Dove |
|------|------|
| Nome, logo, favicon, colore, tema, footer, dati azienda | Impostazioni → Brand |
| Condivisione schermo ospiti, disegno per tutti, guida iniziale, cancellazione dell'eco e riduzione rumore di base | Impostazioni → Riunioni |
| Utenti e password | Impostazioni → Utenti, oppure `USERS` in `.env` |
| SMTP, TURN, IP, porte, chiavi, API key, aggiornamenti | `.env` |
| Limiti dei file in chat (`CHAT_FILE_MAX_MB`, `CHAT_FILES_ROOM_MAX_MB`, `CHAT_FILES_MIN_FREE_MB`), storico qualità chiamate (`CALLSTATS`, `CALLSTATS_DAYS`) | `.env` |
| Sfondo animato delle pagine | Impostazioni → Brand |
| Chi comanda un video di YouTube condiviso | Impostazioni nella stanza → Stanza |
| Password della riunione | quando la pianifichi, nell'elenco delle riunioni o nelle Impostazioni nella stanza |
| File mandati in chat (solo finché dura la riunione) | `data/room-files/` |
| Campioni della qualità delle chiamate | `data/callstats/` |

---

## Aggiornamenti

### Automatici (consigliato)

```bash
bash installa-aggiornamento.sh            # ogni notte alle 05:00, ora italiana
bash installa-aggiornamento.sh 4:30       # ...o a un'altra ora
bash installa-aggiornamento.sh --status   # è pianificato? quando gira? ultimo esito
bash installa-aggiornamento.sh --remove   # per toglierlo
```

`installa-aggiornamento.sh` installa un **timer systemd** (persistente: se
all'ora stabilita il server era spento, l'aggiornamento parte appena si
riaccende) con l'ora italiana, anche se il container è in UTC. Senza systemd
ripiega su cron (`/etc/cron.d`). Toglie da solo la pianificazione vecchia di
`install-cron.sh` (fino alla 1.8.8, ogni mattina alle 08:00), così non girano
in due. `install-cron.sh` e `auto-update.sh` restano e passano tutto ai nomi
nuovi.

Ogni notte `aggiorna-tutto.sh`:

1. se c'è una riunione in corso rimanda (3 volte da 15 minuti, poi procede);
2. scarica l'ultima immagine di base `node:26-alpine` (Node 26 LTS dalla
   1.9.1): così arrivano le correzioni di sicurezza di Node e di Alpine (come
   quella di Brotli di ottobre 2026), che prima non arrivavano mai;
3. porta **tutte** le dipendenze di `server/package.json` all'ultima versione,
   major comprese, con il `package-lock.json`. Il calcolo gira in un container
   usa e getta dove entrano solo quei due file. Una dipendenza con un limite
   (es. `"mediasoup": ">=3.14 <4"`) resta com'è: è il modo per bloccarne una;
4. ricostruisce l'app (sempre con `--pull`) se è cambiato qualcosa: immagine
   di base, librerie, versioni nell'immagine più vecchie che su npm, oppure
   Dockerfile e codice diversi dall'ultima build riuscita (per esempio dopo
   aver copiato una patch);
5. la prova: `/api/health` deve rispondere e il container non deve ripartire
   da solo per 20 secondi. Se no ripristina `package.json`, lock file e
   immagine precedenti — **rollback automatico**;
6. aggiorna **coturn** se è uscita un'immagine nuova, con lo stesso controllo e
   ritorno all'immagine di prima se non resta su;
   poi gli **asset di terze parti del browser** (`setup-mediapipe.sh`,
   `setup-rnnoise.sh`, `setup-emoji.sh`, `setup-fonts.sh`, `setup-effects.sh`,
   `setup-backgrounds.sh`, `setup-gifs.sh`): ogni notte chiede le ultime versioni (`--versioni`,
   poche domande, niente download) e lancia uno script quando è uscita una
   **versione nuova** di MediaPipe, three.js, RNNoise, emojibase, dei font di
   Google, di Twemoji o di un modello (major comprese), quando lo script è
   cambiato con una patch o quando manca un file che aveva scaricato. Scarica in una cartella temporanea e sostituisce i file
   solo se è andato tutto bene: se una CDN o il registro npm non rispondono non
   cancella e non cambia niente, e riprova la notte dopo (dopo 3 notti di fila
   lo segnala come errore). I file sostituiti vanno in `backups/asset-*.tar.gz`,
   i cambi di versione sono nell'email. Niente codice da GitHub;
7. manda il riepilogo: tabella di cosa è cambiato con etichetta
   **major / minor / patch**, cosa è successo (app, Node, coturn) e il comando
   esatto per tornare indietro;
8. fa pulizia di Docker in modo sicuro: tiene le ultime `UPDATE_KEEP_ROLLBACK`
   immagini di rollback (default 5), toglie container fermi, immagini senza tag
   e cache di build più vecchia di 7 giorni. Non usa mai `prune -a`.

Backup: `backups/` (ultimi 10). Log: `logs/aggiorna-tutto.log` (e
`logs/build.log`, `logs/npm-risoluzione.log`, `logs/asset-*.log`).

| Variabile | Default | Significato |
|-----------|---------|-------------|
| `UPDATE_NOTIFY_EMAIL` (o `AGG_MAIL_A`) | — | dove arriva il riepilogo |
| `UPDATE_MAIL_ALWAYS` (o `AGG_MAIL_SEMPRE`) | `0` | `1` = email anche quando non cambia niente |
| `UPDATE_SKIP_IF_BUSY` | `1` | rimanda se ci sono persone collegate |
| `UPDATE_BUSY_RETRIES` / `UPDATE_BUSY_WAIT` | `3` / `900` | quante volte / ogni quanti secondi |
| `UPDATE_KEEP_ROLLBACK` (o `AGG_TIENI_ROLLBACK`) | `5` | immagini di rollback da tenere |
| `AGG_ATTESA_SERVIZI` | `600` | secondi di attesa perché coturn resti su con l'immagine nuova |
| `UPDATE_CHECK` | `0` | vecchia email "aggiornamenti disponibili", senza aggiornare |

### A mano

```bash
bash aggiorna-tutto.sh --dry-run    # mostra cosa cambierebbe, senza toccare niente
bash aggiorna-tutto.sh              # aggiorna adesso
bash aggiorna-tutto.sh --force      # aggiorna adesso anche con riunioni in corso
docker compose build --pull app && docker compose up -d app   # dopo modifiche a server/, public/assets/i18n o al Dockerfile
docker compose restart app          # dopo modifiche a CSS/JS/HTML (montati live)
```

---

## API esterna

Attiva se `EXTERNAL_API_KEY` è impostata. La chiave va nell'header `x-api-key`.

| Metodo | Endpoint | A cosa serve |
|--------|----------|--------------|
| `GET` | `/api/external/health` | stato |
| `POST` | `/api/external/generate-guest-token` | link ospite per una stanza |
| `POST` | `/api/external/schedule-meeting` | crea una riunione e manda gli inviti |
| `DELETE` | `/api/external/meeting/:id` | elimina una riunione |

`schedule-meeting` accetta anche una `password` facoltativa (da 4 a 64 caratteri):
gli ospiti la dovranno scrivere per entrare, e gli inviti la riportano.

`GET /api/health` (senza chiave) restituisce `{ ok, uptime, rooms, peers, version }`
ed è usato dall'aggiornamento automatico per non riavviare durante una chiamata.

---

## Scorciatoie da tastiera

`M` microfono · `A` casse · `V` videocamera · `S` presenta · `D` disegna · `H` alza la mano ·
`C` chat · `U` persone · `Spazio` tenuto premuto da muto per parlare (push-to-talk).
Mentre disegni: `P` penna, `E` evidenziatore, `A` freccia, `R` riquadro,
`O` cerchio, `T` testo, `X` gomma, `L` laser, `Ctrl+Z` annulla, `Esc` esci.
Nella chat: `Invio` manda, `Maiusc+Invio` va a capo; funziona il Markdown:
`**grassetto**`, `*corsivo*`, `~~barrato~~`, `` `codice` ``, elenchi e citazioni con `>`.

---

## Problemi frequenti

- **La build fallisce con `gyp ERR! … FetchError … headers.tar.gz`** — dalla
  1.5.3 il Dockerfile usa gli header di Node già presenti nell'immagine invece
  di scaricarli da unofficial-builds.nodejs.org (dalla 1.9.2 li copia nella
  cache di node-gyp, `~/.cache/node-gyp/<versione>`, così non serve più
  `npm_config_nodedir`, che npm 12 smetterà di passare). Aggiorna il
  Dockerfile e ricostruisci.
- **Audio/video non si collega per alcuni** — l'intervallo delle porte RTC va
  inoltrato in **UDP e TCP** e `ANNOUNCED_IP` deve essere l'IP pubblico. Dietro
  firewall rigidi è il TURN che salva la situazione: controlla `TURN_*`.
- **Camera o microfono bloccati** — la pagina deve essere servita in HTTPS.
- **Qualcuno si sente troppo basso** — popup del microfono (freccina accanto al
  microfono): la barra mostra il segnale reale. Se si muove appena, alza il
  volume d'ingresso nelle impostazioni audio del computer. Se il volume
  d'ingresso si abbassa da solo, spegni "Regola il volume del microfono
  automaticamente".
- **Eco** — di solito casse senza cuffie, o due dispositivi nella stessa stanza.
- **Gli inviti non arrivano** — Impostazioni → Sistema mostra lo stato SMTP e ha
  il pulsante per l'email di prova.
- **Gli aggiornamenti non partono** — `bash installa-aggiornamento.sh --status`.
- **Non senti gli altri** — ▾ delle casse → *Fai un suono di prova*. Se non
  senti nemmeno quello, il browser ha perso l'uscita audio: *Ricollega
  l'audio*, e se non basta chiudi e riapri il browser. Con le cuffie
  Bluetooth scegli il microfono del computer: usare quello delle cuffie le
  mette in "modalità telefono" (audio peggiore e, sul Mac, può lasciare il
  browser senza suono).
- **La videocamera non torna dopo una chiamata FaceTime / Zoom** — quando
  un'altra app prende la webcam la videocamera si spegne e compare un
  messaggio; torna da sola appena l'altra app la libera (riprova ogni pochi
  secondi, sempre sulla stessa camera). Si può anche premere *Riprova* o
  riaccenderla dalla barra: niente da ricaricare.
- **Qualcuno entra e non sente** — da organizzatore apri ⋮ → *Rete e
  qualità*: la sezione Partecipanti mostra la sua connessione. Sul server
  `docker logs tdt-app 2>&1 | grep CONN` registra anche cosa ha fatto il suo
  browser con l'audio (`audio ev=play-blocked` = riproduzione bloccata finché
  non tocca lo schermo, `no-data` = flusso senza dati, `consume-error`,
  `sink-error`) e le righe `rejoin` di chi rientra dopo una caduta.
- **I file grandi in chat si fermano a pochi MB, o dopo circa 1 minuto** — il
  reverse proxy davanti a Tiditalk ha un suo limite di upload e i suoi
  timeout. In NPMplus / Nginx Proxy Manager, proxy host → *Advanced*:
  `client_max_body_size 0; proxy_request_buffering off; proxy_read_timeout 3600s; proxy_send_timeout 3600s;`
  (la dimensione la controlla Tiditalk: `CHAT_FILE_MAX_MB`). I file stanno in
  `data/`, quindi sul disco serve spazio: sotto `CHAT_FILES_MIN_FREE_MB`
  liberi i file nuovi vengono rifiutati.
- **Inquadratura automatica o palmo aperto non fanno niente** — serve WebGL
  nel browser (accelerazione hardware accesa). Senza si spengono da soli con
  un avviso.
- **Un video di YouTube dice che non si può riprodurre qui** — chi l'ha
  caricato non permette di incorporarlo (errori YouTube 101/150): condividi
  lo schermo.
- **Diagnostica dalla console del browser** (organizzatori):
  `tdConnLog('Nome')` cadute ed eventi del microfono di un partecipante,
  `tdMicInfo()` stato reale del tuo microfono,
  `tdCamInfo()` risoluzione di anteprima, video inviato e camera.

---

## Licenza

Tiditalk è software libero rilasciato sotto
**GNU Affero General Public License v3.0 o successiva** — vedi [LICENSE](LICENSE).

Puoi usarlo, modificarlo e ridistribuirlo, anche commercialmente. Se offri una
versione **modificata** come servizio in rete, devi rendere disponibile il suo
codice sorgente a chi la usa: la finestra "Informazioni" di ogni stanza porta al
sorgente — imposta `SOURCE_URL` in `.env` perché punti al tuo fork.

Componenti di terze parti e relative licenze: [THIRD-PARTY.md](THIRD-PARTY.md).

Copyright © Giuseppe Sciarra — [Tastiere Digitali](https://tastieredigitali.it)

---

## Sostieni il progetto

Se Tiditalk ti è utile, puoi sostenerne lo sviluppo:

**[paypal.me/raxiel87](https://paypal.me/raxiel87)**

Segnalazioni di bug e pull request sono benvenute.
