import type {scripts as source} from '../en/scripts';
import type {Same} from '../translate';

export const scripts: Same<typeof source> = {
  'poll.canCome': {one: '{count} persona disponibile', many: '{count} persone disponibili', other: '{count} persone disponibili'},
  'poll.save': 'Salva la mia risposta',
  'poll.tick': 'Selezioni gli orari che le vanno bene oppure «Nessuno mi va bene».',
  'poll.saved': 'Grazie, la sua risposta è salvata. Le scriveremo quando sarà scelto un orario. Fino ad allora può modificarla qui.',

  'rate.choose': 'Scelga una valutazione.',
  'rate.thanks': 'Grazie per la sua valutazione',

  'sale.failed': 'Il pagamento non è andato a buon fine. Non è stato addebitato nulla. Riprovi.',
  'sale.notHere': 'Questo metodo di pagamento non può aprirsi qui. Ne scelga un altro o riprovi più tardi.',
  'sale.notOpened': 'Non è stato possibile aprire il pagamento. Riprovi.',
  'sale.notLoaded': 'Non è stato possibile caricare la finestra di pagamento. Controlli la connessione o disattivi eventuali blocchi dei contenuti, poi riprovi.',
  'checkout.failed': 'Non è stato possibile aprire il pagamento. Riprovi.',
  'checkout.offline': 'Non è stato possibile aprire il pagamento. Controlli la connessione e riprovi.',

  'talk.ready': 'C’è qualcuno pronto a parlare con lei',
  'talk.readyText': 'La riunione si apre adesso. Se non si apre, prema il pulsante.',
  'talk.nobody': 'Al momento nessuno ha potuto rispondere',
  'talk.nobodyText': 'Ci dispiace. Scelga piuttosto un orario che le va bene.',
  'waiting.left': 'Non è più in lista d’attesa',
  'waiting.leftText': 'Non le scriveremo più al riguardo.',
  'address.done': 'Questo indirizzo riceve le e-mail sulle prenotazioni',
  'news.done': 'Da ora riceverà le nostre novità via e-mail',

  'start.tick': 'Selezioni questa casella per continuare.',
  'start.sending': 'Un momento…',
  'start.failed': 'Qualcosa è andato storto. Riprovi.',
  'start.found': 'Abbiamo trovato la pagina giusta per lei. Si apre in una nuova scheda.',

  'event.when': '{date}, {from}–{until}',
  'event.days': '{date}, {from} – {last}, {until}',
  'event.yours': 'Nel suo fuso orario: {when}',
  'event.choose': 'Scelga un biglietto.',
  'event.get': 'Ottieni il biglietto',
  'event.pay': 'Vai al pagamento',
  'event.check': 'Controlli la sua e-mail.',
  'event.checkLede': 'Se {email} non aveva ancora un biglietto, ora ne ha uno. Se aveva già i suoi biglietti, non è stato aggiunto nulla. In entrambi i casi abbiamo inviato i biglietti a quell’indirizzo.',
};
