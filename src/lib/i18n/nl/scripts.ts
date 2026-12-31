import type {scripts as source} from '../en/scripts';
import type {Same} from '../translate';

export const scripts: Same<typeof source> = {
  'poll.canCome': {one: '{count} persoon kan', other: '{count} personen kunnen'},
  'poll.save': 'Mijn antwoord opslaan',
  'poll.tick': 'Vink de tijden aan waarop u kunt, of ‘Ik kan op geen van deze tijden’.',
  'poll.saved': 'Bedankt, uw antwoord is opgeslagen. We mailen u zodra er een tijd is gekozen. Tot dan kunt u uw antwoord hier wijzigen.',

  'rate.choose': 'Kies hoe het was.',
  'rate.thanks': 'Bedankt voor uw beoordeling',

  'sale.failed': 'De betaling is niet gelukt. Er is niets afgeschreven. Probeer het opnieuw.',
  'sale.notHere': 'Deze betaalmethode kan hier niet worden geopend. Kies een andere, of probeer het later opnieuw.',
  'sale.notOpened': 'De betaling kon niet worden geopend. Probeer het opnieuw.',
  'sale.notLoaded': 'Het betaalvenster kon niet worden geladen. Controleer uw verbinding of zet uw adblocker uit, en probeer het opnieuw.',
  'checkout.failed': 'De betaalpagina kon niet worden geopend. Probeer het opnieuw.',
  'checkout.offline': 'De betaalpagina kon niet worden geopend. Controleer uw verbinding en probeer het opnieuw.',

  'talk.ready': 'Er staat iemand voor u klaar',
  'talk.readyText': 'Het gesprek wordt nu geopend. Gebeurt dat niet, klik dan op de knop.',
  'talk.nobody': 'Er kon nu niemand opnemen',
  'talk.nobodyText': 'Onze excuses. Kies in plaats daarvan een tijd die u schikt.',
  'waiting.left': 'U staat niet meer op de wachtlijst',
  'waiting.leftText': 'We mailen u hier niet meer over.',
  'address.done': 'Dit adres krijgt e-mails over boekingen',
  'news.done': 'U krijgt ons nieuws voortaan per e-mail',

  'start.tick': 'Vink dit vakje aan om verder te gaan.',
  'start.sending': 'Een ogenblik…',
  'start.failed': 'Er ging iets mis. Probeer het opnieuw.',
  'start.found': 'We hebben de juiste plek voor u gevonden. Die wordt in een nieuw tabblad geopend.',

  'event.when': '{date}, {from} tot {until}',
  'event.days': '{date} om {from} tot {last} om {until}',
  'event.yours': 'In uw tijdzone: {when}',
  'event.choose': 'Kies een ticket.',
  'event.get': 'Mijn ticket bestellen',
  'event.pay': 'Door naar betalen',
  'event.check': 'Kijk in uw e-mail.',
  'event.checkLede': 'Als {email} hiervoor nog geen ticket had, is er nu een. Had dit adres zijn tickets al, dan is er niets bijgekomen. In beide gevallen hebben we de tickets naar dat adres gestuurd.',
};
