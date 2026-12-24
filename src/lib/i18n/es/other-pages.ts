import type {otherPages as source} from '../en/other-pages';
import type {Same} from '../translate';

export const otherPages: Same<typeof source> = {
  'poll.label': '¿Qué horas te vienen bien?',
  'poll.meeting': 'Reunión',
  'poll.phone': 'Por teléfono',
  'poll.broken': 'Esta encuesta no funciona',
  'poll.missing': 'Puede que el enlace esté cortado o que se haya borrado la encuesta. Pide el enlace otra vez.',
  'poll.set': 'La hora está fijada: {time}',
  'poll.over': 'El plazo para responder ha terminado.',
  'poll.closed': 'Esta encuesta está cerrada. No dio lugar a ninguna reunión.',
  'poll.cancelled': 'Esta reunión se ha cancelado.',
  'poll.every': 'Marca todas las horas a las que puedes venir',
  'poll.zone': 'Horas en {zone}.',
  'poll.none': 'Ninguna me viene bien',
  'poll.names': 'Para decirte qué hora se elige. Los demás ven tu nombre, nunca tu dirección.',
  'poll.private': 'Para decirte qué hora se elige. Los demás no ven ni tu nombre ni tu dirección.',
  'poll.send': 'Enviar mi respuesta',
  'poll.until': 'Puedes responder hasta el {time}.',
};
