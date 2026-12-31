import type {scripts as source} from '../en/scripts';
import type {Same} from '../translate';

export const scripts: Same<typeof source> = {
  'poll.canCome': {one: '{count} Person kann', other: '{count} Personen können'},
  'poll.save': 'Antwort speichern',
  'poll.tick': 'Wählen Sie die Zeiten aus, zu denen Sie können, oder „Keine dieser Zeiten passt mir“.',
  'poll.saved': 'Vielen Dank, Ihre Antwort ist gespeichert. Wir schreiben Ihnen, sobald eine Zeit gewählt wurde. Bis dahin können Sie Ihre Antwort hier ändern.',

  'rate.choose': 'Bitte wählen Sie, wie es war.',
  'rate.thanks': 'Vielen Dank für Ihre Rückmeldung',

  'sale.failed': 'Die Zahlung ist fehlgeschlagen. Es wurde nichts abgebucht. Bitte versuchen Sie es erneut.',
  'sale.notHere': 'Diese Zahlungsart lässt sich hier nicht öffnen. Wählen Sie eine andere oder versuchen Sie es später erneut.',
  'sale.notOpened': 'Die Zahlung konnte nicht geöffnet werden. Bitte versuchen Sie es erneut.',
  'sale.notLoaded': 'Das Zahlungsfenster konnte nicht geladen werden. Prüfen Sie Ihre Verbindung oder schalten Sie Ihren Werbeblocker aus und versuchen Sie es dann erneut.',
  'checkout.failed': 'Die Zahlungsseite konnte nicht geöffnet werden. Bitte versuchen Sie es erneut.',
  'checkout.offline': 'Die Zahlungsseite konnte nicht geöffnet werden. Prüfen Sie Ihre Verbindung und versuchen Sie es erneut.',

  'talk.ready': 'Jetzt ist jemand für Sie da',
  'talk.readyText': 'Das Online-Meeting wird jetzt geöffnet. Falls nichts passiert, klicken Sie auf die Schaltfläche.',
  'talk.nobody': 'Gerade konnte niemand antworten',
  'talk.nobodyText': 'Das tut uns leid. Bitte wählen Sie stattdessen eine Zeit, die Ihnen passt.',
  'waiting.left': 'Sie stehen nicht mehr auf der Warteliste',
  'waiting.leftText': 'Sie erhalten dazu keine E-Mails mehr von uns.',
  'address.done': 'Diese Adresse erhält E-Mails zu Buchungen',
  'news.done': 'Sie erhalten ab jetzt unsere Neuigkeiten per E-Mail',

  'start.tick': 'Bitte setzen Sie dieses Häkchen, um fortzufahren.',
  'start.sending': 'Einen Moment…',
  'start.failed': 'Etwas ist schiefgelaufen. Bitte versuchen Sie es erneut.',
  'start.found': 'Wir haben das Passende für Sie gefunden. Es wird in einem neuen Tab geöffnet.',

  'event.when': '{date}, {from} bis {until}',
  'event.days': '{date}, {from} bis {last}, {until}',
  'event.yours': 'In Ihrer Zeitzone: {when}',
  'event.choose': 'Bitte wählen Sie ein Ticket.',
  'event.get': 'Ticket holen',
  'event.pay': 'Weiter zur Zahlung',
  'event.check': 'Sehen Sie in Ihre E-Mails.',
  'event.checkLede': 'Wenn es für {email} hierfür noch kein Ticket gab, gibt es jetzt eines. Waren schon alle Tickets vergeben, die diese Adresse haben kann, kam nichts Neues dazu. In beiden Fällen haben wir die Tickets an diese Adresse geschickt.',
};
