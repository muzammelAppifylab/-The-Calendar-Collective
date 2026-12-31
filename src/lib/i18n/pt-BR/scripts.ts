import type {scripts as source} from '../en/scripts';
import type {Same} from '../translate';

export const scripts: Same<typeof source> = {
  'poll.canCome': {one: '{count} pessoa pode', many: '{count} pessoas podem', other: '{count} pessoas podem'},
  'poll.save': 'Salvar minha resposta',
  'poll.tick': 'Marque os horários em que você pode ou “Nenhum destes horários serve para mim”.',
  'poll.saved': 'Obrigado, sua resposta foi salva. Enviaremos um e-mail quando um horário for escolhido. Até lá, você pode mudá-la aqui.',

  'rate.choose': 'Escolha como foi.',
  'rate.thanks': 'Obrigado por nos contar',

  'sale.failed': 'O pagamento não foi concluído. Nada foi cobrado. Tente de novo.',
  'sale.notHere': 'Esta forma de pagamento não abre aqui. Escolha outra ou tente de novo mais tarde.',
  'sale.notOpened': 'Não foi possível abrir o pagamento. Tente de novo.',
  'sale.notLoaded': 'Não foi possível carregar a janela de pagamento. Verifique sua conexão ou desative o bloqueador de conteúdo e tente de novo.',
  'checkout.failed': 'Não foi possível abrir o pagamento. Tente de novo.',
  'checkout.offline': 'Não foi possível abrir o pagamento. Verifique sua conexão e tente de novo.',

  'talk.ready': 'Já há alguém à sua espera',
  'talk.readyText': 'A reunião vai abrir agora. Se não abrir, clique no botão.',
  'talk.nobody': 'Ninguém pôde atender agora',
  'talk.nobodyText': 'Sentimos muito. Escolha um horário que sirva para você.',
  'waiting.left': 'Você saiu da lista de espera',
  'waiting.leftText': 'Não enviaremos mais e-mails sobre isso.',
  'address.done': 'Este endereço recebe os e-mails de agendamentos',
  'news.done': 'A partir de agora você recebe nossas novidades por e-mail',

  'start.tick': 'Marque esta caixa para continuar.',
  'start.sending': 'Um momento…',
  'start.failed': 'Algo deu errado. Tente de novo.',
  'start.found': 'Encontramos o lugar certo para você. Ele abre em uma nova aba.',

  'event.when': '{date}, das {from} às {until}',
  'event.days': '{date}, às {from}, até {last}, às {until}',
  'event.yours': 'No seu fuso horário: {when}',
  'event.choose': 'Escolha um ingresso.',
  'event.get': 'Garantir meu ingresso',
  'event.pay': 'Ir para o pagamento',
  'event.check': 'Confira seu e-mail.',
  'event.checkLede': 'Se {email} ainda não tinha ingresso, agora tem um. Se já tinha seus ingressos, nada foi acrescentado. Nos dois casos, enviamos os ingressos para esse e-mail.',
};
