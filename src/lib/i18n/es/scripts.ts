import type {scripts as source} from '../en/scripts';
import type {Same} from '../translate';

export const scripts: Same<typeof source> = {
  'poll.canCome': {one: 'Puede {count}', many: 'Pueden {count}', other: 'Pueden {count}'},
  'poll.save': 'Guardar mi respuesta',
  'poll.tick': 'Marca las horas a las que puedes venir, o «Ninguna me viene bien».',
  'poll.saved': 'Gracias, tu respuesta está guardada. Te escribiremos cuando se elija una hora. Hasta entonces puedes cambiarla aquí.',
};
