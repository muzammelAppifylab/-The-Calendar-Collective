import type {scripts as source} from '../en/scripts';
import type {Same} from '../translate';

export const scripts: Same<typeof source> = {
  'poll.canCome': {zero: 'لا أحد يستطيع الحضور', one: 'شخص واحد يستطيع الحضور', two: 'شخصان يستطيعان الحضور', few: '{count} أشخاص يستطيعون الحضور', many: '{count} شخصًا يستطيعون الحضور', other: '{count} شخص يستطيعون الحضور'},
  'poll.save': 'حفظ إجابتي',
  'poll.tick': 'حدّد الأوقات التي تستطيع الحضور فيها، أو «لا يناسبني أي منها».',
  'poll.saved': 'شكرًا، حُفظت إجابتك. سنراسلك عند اختيار الوقت، ويمكنك تغييرها هنا حتى ذلك الحين.',
};
