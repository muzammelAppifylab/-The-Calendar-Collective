import type {otherErrors as source} from '../en/other-errors';
import type {Same} from '../translate';

export const otherErrors: Same<typeof source> = {
  'err.poll.gone': 'لم يعد هذا الاستطلاع يعمل. اطلب رابطًا جديدًا.',
  'err.poll.times': 'اختر من الأوقات المعروضة.',
  'err.poll.blocked': 'لا يمكنك الإجابة عن هذا الاستطلاع عبر الإنترنت. تواصل مع {@host}.',
  'err.poll.chosen': 'اختير الوقت بالفعل.',
  'err.poll.over': 'لم يعد هذا الاستطلاع يقبل إجابات.',
  'err.poll.changed': 'تغيّرت الأوقات. أعد تحميل الصفحة واختر من جديد.',
  'err.poll.other': 'أجاب أحدهم بهذا العنوان من قبل. لتغيير تلك الإجابة استخدم المتصفح الذي أُرسلت منه.',
  'err.poll.full': 'بلغ هذا الاستطلاع حدّه الأقصى من الإجابات: {max}.',
  'err.poll.again': 'أعد تحميل الصفحة وأجب من جديد.',
};
