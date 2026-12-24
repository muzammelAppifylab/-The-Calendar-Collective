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
};
