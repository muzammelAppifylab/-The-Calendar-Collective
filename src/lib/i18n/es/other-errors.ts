import type {otherErrors as source} from '../en/other-errors';
import type {Same} from '../translate';

export const otherErrors: Same<typeof source> = {
  'err.poll.gone': 'Esta encuesta ya no funciona. Pide un enlace nuevo.',
  'err.poll.times': 'Elige entre las horas propuestas.',
  'err.poll.blocked': 'No puedes responder a esta encuesta en línea. Contacta con tu {@host}.',
  'err.poll.chosen': 'Ya se ha elegido una hora.',
  'err.poll.over': 'Esta encuesta ya no admite respuestas.',
  'err.poll.changed': 'Las horas han cambiado. Recarga la página y elige de nuevo.',
  'err.poll.other': 'Alguien ya respondió con esta dirección. Para cambiar esa respuesta, usa el navegador desde el que se envió.',
  'err.poll.full': 'Esta encuesta ya tiene {max} respuestas, el máximo que admite.',
  'err.poll.again': 'Recarga la página y responde de nuevo.',

  'err.rate.none': 'Esta visita no se puede valorar.',
  'err.rate.max': 'Como máximo, {max} caracteres.',
  'err.rate.over': 'Ya no se puede cambiar. Gracias por contárnoslo.',

  'err.sale.link': 'Este enlace de pago no funciona. Pide uno nuevo.',
  'err.sale.paid': 'Esto ya está pagado. No debes nada más.',
  'err.sale.refunded': 'Esto se pagó y se devolvió. Pide un enlace nuevo.',
  'err.sale.stopped': 'Este enlace de pago se ha desactivado. Pide uno nuevo.',
  'err.sale.expired': 'Este enlace de pago ha caducado. Pide uno nuevo.',
  'err.sale.reload': 'Recarga la página e inténtalo de nuevo.',
  'err.sale.cant': 'Ahora mismo no se puede pagar. Inténtalo más tarde o contacta con nosotros.',
  'err.sale.one': 'Aquí las entradas se pagan de una en una. Elige una y vuelve a apuntarte para la siguiente.',
  'err.sale.over': 'Ese pago ha terminado. Empieza de nuevo.',
  'err.sale.package': 'Este bono no está a la venta.',
  'err.sale.none': 'No existe ese pago.',
  'err.sale.bought': 'Acabas de comprar este bono. Recarga la página para verlo.',

  'err.talk.gone': 'Esta página ya no funciona. Vuelve a pedirlo desde la página de reserva.',
  'err.wait.gone': 'Ya no estás en esta lista de espera.',
  'err.room.gone': 'Esta sala no existe. Pide el enlace otra vez.',
  'err.room.down': 'Las reuniones no responden. Inténtalo de nuevo en un minuto.',

  'err.start.gone': 'Este formulario no existe.',
};
