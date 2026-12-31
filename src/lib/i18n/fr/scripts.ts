import type {scripts as source} from '../en/scripts';
import type {Same} from '../translate';

export const scripts: Same<typeof source> = {
  'poll.canCome': {one: '{count} personne disponible', many: '{count} personnes disponibles', other: '{count} personnes disponibles'},
  'poll.save': 'Enregistrer ma réponse',
  'poll.tick': 'Cochez les créneaux qui vous conviennent, ou « Aucun ne me convient ».',
  'poll.saved': 'Merci, votre réponse est enregistrée. Nous vous écrirons dès qu’un créneau sera choisi. D’ici là, vous pouvez la modifier ici.',

  'rate.choose': 'Choisissez une note.',
  'rate.thanks': 'Merci pour votre avis',

  'sale.failed': 'Le paiement n’a pas abouti. Rien n’a été débité. Réessayez.',
  'sale.notHere': 'Ce moyen de paiement ne peut pas s’ouvrir ici. Choisissez-en un autre ou réessayez plus tard.',
  'sale.notOpened': 'Le paiement n’a pas pu s’ouvrir. Réessayez.',
  'sale.notLoaded': 'La fenêtre de paiement n’a pas pu être chargée. Vérifiez votre connexion ou désactivez votre bloqueur de contenu, puis réessayez.',
  'checkout.failed': 'Le paiement n’a pas pu s’ouvrir. Réessayez.',
  'checkout.offline': 'Le paiement n’a pas pu s’ouvrir. Vérifiez votre connexion et réessayez.',

  'talk.ready': 'Quelqu’un est prêt à vous parler',
  'talk.readyText': 'La réunion s’ouvre maintenant. Si rien ne se passe, cliquez sur le bouton.',
  'talk.nobody': 'Personne n’a pu répondre pour le moment',
  'talk.nobodyText': 'Nous en sommes désolés. Choisissez plutôt un créneau qui vous convient.',
  'waiting.left': 'Vous avez quitté la liste d’attente',
  'waiting.leftText': 'Nous ne vous écrirons plus à ce sujet.',
  'address.done': 'Cette adresse reçoit les e-mails de réservation',
  'news.done': 'Vous recevrez désormais nos actualités par e-mail',

  'start.tick': 'Cochez cette case pour continuer.',
  'start.sending': 'Un instant…',
  'start.failed': 'Une erreur s’est produite. Réessayez.',
  'start.found': 'Nous avons trouvé la page qu’il vous faut. Elle s’ouvre dans un nouvel onglet.',

  'event.when': '{date}, de {from} à {until}',
  'event.days': 'du {date} à {from} au {last} à {until}',
  'event.yours': 'Dans votre fuseau horaire : {when}',
  'event.choose': 'Choisissez un billet.',
  'event.get': 'Obtenir mon billet',
  'event.pay': 'Passer au paiement',
  'event.check': 'Consultez vos e-mails.',
  'event.checkLede': 'Si {email} n’avait pas encore de billet, il y en a un maintenant. Si cette adresse avait déjà ses billets, rien n’a été ajouté. Dans les deux cas, nous y avons envoyé les billets.',
};
