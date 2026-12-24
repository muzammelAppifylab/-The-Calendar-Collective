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
};
