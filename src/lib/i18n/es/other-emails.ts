import type {otherEmails as source} from '../en/other-emails';
import type {Same} from '../translate';

export const otherEmails: Same<typeof source> = {
  'mail.dear': 'Hola, {name}:',
  'mail.poll.set.subject': 'Hora fijada: {title}',
  'mail.poll.set': 'Ya hay hora para {title}: {when}.',
  'mail.poll.moved.subject': 'Nueva hora: {title}',
  'mail.poll.moved': '{title} cambia de hora: {when}.',
  'mail.poll.cancelled': '{title}, {when}, se ha cancelado.',
  'mail.poll.online': 'En línea. El enlace para unirte está en tu página, aquí abajo.',
  'mail.poll.link': 'En línea: {link}',
  'mail.poll.later': 'Es en línea. Tu {@host} te enviará el enlace para unirte.',
  'mail.poll.without': 'Dijiste que esta hora no te viene bien, así que no te esperamos.',
  'mail.poll.calendar': 'En tu página hay un archivo para añadirla a tu calendario.',

  'mail.rate.subject': '¿Qué tal fue {title}?',
  'mail.rate': 'Gracias por venir a {title}. ¿Qué tal fue?',
  'mail.rate.why': 'Son unos segundos y nos ayuda a mejorar.',
  'mail.rate.open': 'Valora tu visita',

  'mail.greet': 'Hola:',
  'mail.paylink.subject': 'Pago pendiente: {title}',
  'mail.paylink': 'Este es el enlace para pagar {title}. La página muestra el importe antes de pagar.',

  'mail.wait.subject': 'Estás en la lista de espera: {title}',
  'mail.wait': 'Estás en la lista de espera de {title}, del {from} al {until}. Te escribiremos cuando se libere una hora en esos días.',
  'mail.wait.page': 'Abre la página de abajo para ver tu lugar o salir de la lista. Si no pediste esto, sal de la lista ahí.',
  'mail.offer.subject': 'Se ha liberado una hora: {title}',
  'mail.offer': 'Se ha liberado una hora para {title}: {when}.',
  'mail.offer.keep': 'Te la guardamos hasta el {until}. Abre la página de abajo para reservarla o para salir de la lista de espera. Después pasa a la siguiente persona.',
  'mail.unfinished.subject': '¿Terminas tu reserva de {title}?',
  'mail.unfinished': 'Empezaste a reservar {title} pero no terminaste. Tus datos siguen ahí: elige una hora y queda reservado.',
  'mail.unfinished.once': 'Este es el único correo sobre ello.',
  'mail.unfinished.open': 'Elegir una hora',
};
