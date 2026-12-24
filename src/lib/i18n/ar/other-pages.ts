import type {otherPages as source} from '../en/other-pages';
import type {Same} from '../translate';

export const otherPages: Same<typeof source> = {
  'poll.label': 'ما الأوقات التي تناسبك؟',
  'poll.meeting': 'اجتماع',
  'poll.phone': 'عبر الهاتف',
  'poll.broken': 'هذا الاستطلاع لا يعمل',
  'poll.missing': 'ربما نُسخ الرابط ناقصًا أو حُذف الاستطلاع. اطلب الرابط من جديد.',
  'poll.set': 'تحدّد الوقت: {time}',
  'poll.over': 'انتهى وقت الإجابة.',
  'poll.closed': 'أُغلق هذا الاستطلاع ولم ينتج عنه اجتماع.',
  'poll.cancelled': 'أُلغي هذا الاجتماع.',
  'poll.every': 'حدّد كل الأوقات التي تستطيع الحضور فيها',
  'poll.zone': 'الأوقات بتوقيت {zone}.',
  'poll.none': 'لا يناسبني أي منها',
  'poll.names': 'لنخبرك بالوقت الذي يُختار. يرى الآخرون اسمك، ولا يرون عنوانك أبدًا.',
  'poll.private': 'لنخبرك بالوقت الذي يُختار. لا يرى الآخرون اسمك ولا عنوانك.',
  'poll.send': 'إرسال إجابتي',
  'poll.until': 'يمكنك الإجابة حتى {time}.',
};
