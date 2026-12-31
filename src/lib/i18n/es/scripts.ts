import type {scripts as source} from '../en/scripts';
import type {Same} from '../translate';

export const scripts: Same<typeof source> = {
  'poll.canCome': {one: 'Puede {count}', many: 'Pueden {count}', other: 'Pueden {count}'},
  'poll.save': 'Guardar mi respuesta',
  'poll.tick': 'Marca las horas a las que puedes venir, o «Ninguna me viene bien».',
  'poll.saved': 'Gracias, tu respuesta está guardada. Te escribiremos cuando se elija una hora. Hasta entonces puedes cambiarla aquí.',

  'rate.choose': 'Elige qué tal fue.',
  'rate.thanks': 'Gracias por contárnoslo',

  'sale.failed': 'El pago no se ha completado. No se ha cobrado nada. Inténtalo de nuevo.',
  'sale.notHere': 'Esta forma de pago no se puede abrir aquí. Elige otra o inténtalo más tarde.',
  'sale.notOpened': 'No se ha podido abrir el pago. Inténtalo de nuevo.',
  'sale.notLoaded': 'No se ha podido cargar la ventana de pago. Revisa tu conexión o desactiva el bloqueador de contenido e inténtalo de nuevo.',
  'checkout.failed': 'No se ha podido abrir el pago. Inténtalo de nuevo.',
  'checkout.offline': 'No se ha podido abrir el pago. Revisa tu conexión e inténtalo de nuevo.',

  'talk.ready': 'Ya hay alguien listo para atenderte',
  'talk.readyText': 'La reunión se abre ahora. Si no se abre, pulsa el botón.',
  'talk.nobody': 'Nadie ha podido responder ahora',
  'talk.nobodyText': 'Lo sentimos. Elige una hora que te venga bien.',
  'waiting.left': 'Has salido de la lista de espera',
  'waiting.leftText': 'Ya no te escribiremos sobre esto.',
  'address.done': 'Esta dirección recibe correos de reservas',
  'news.done': 'A partir de ahora recibirás nuestras novedades por correo',

  'start.tick': 'Marca esta casilla para seguir.',
  'start.sending': 'Un momento…',
  'start.failed': 'Algo ha fallado. Vuelve a intentarlo.',
  'start.found': 'Hemos encontrado el lugar adecuado para ti. Se abre en una pestaña nueva.',

  'event.when': '{date}, de {from} a {until}',
  'event.days': 'del {date}, {from}, al {last}, {until}',
  'event.yours': 'En tu hora: {when}',
  'event.choose': 'Elige una entrada.',
  'event.get': 'Conseguir mi entrada',
  'event.pay': 'Continuar al pago',
  'event.check': 'Revisa tu correo.',
  'event.checkLede': 'Si {email} todavía no tenía entrada, ahora tiene una. Si ya tenía sus entradas, no se ha añadido nada. En ambos casos hemos enviado las entradas a esa dirección.',
};
