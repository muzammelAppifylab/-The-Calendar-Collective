import type {otherEmails as source} from '../en/other-emails';
import type {Same} from '../translate';

export const otherEmails: Same<typeof source> = {
  'mail.dear': 'مرحبًا {name}،',
  'mail.poll.set.subject': 'تحدّد الوقت: {title}',
  'mail.poll.set': 'اختير وقت {title}: {when}.',
  'mail.poll.moved.subject': 'وقت جديد: {title}',
  'mail.poll.moved': 'انتقل {title} إلى وقت جديد: {when}.',
  'mail.poll.cancelled': 'أُلغي {title}، وكان موعده {when}.',
  'mail.poll.online': 'عبر الإنترنت. رابط الانضمام في صفحتك أدناه.',
  'mail.poll.link': 'عبر الإنترنت: {link}',
  'mail.poll.later': 'الاجتماع عبر الإنترنت. سيرسل إليك {@host} رابط الانضمام.',
  'mail.poll.without': 'ذكرتَ أن هذا الوقت لا يناسبك، فلا ننتظر حضورك.',
  'mail.poll.calendar': 'في صفحتك ملف تقويم لإضافته إلى تقويمك.',

  'mail.rate.subject': 'كيف كان {title}؟',
  'mail.rate': 'شكرًا لحضورك {title}. كيف كان؟',
  'mail.rate.why': 'لن يستغرق ذلك سوى ثوانٍ، ويساعدنا على التحسّن.',
  'mail.rate.open': 'قيّم زيارتك',

  'mail.greet': 'مرحبًا،',
  'mail.paylink.subject': 'للدفع: {title}',
  'mail.paylink': 'هذا رابط الدفع مقابل {title}. تعرض الصفحة المبلغ قبل أن تدفع.',

  'mail.wait.subject': 'أنت على قائمة الانتظار: {title}',
  'mail.wait': 'أنت على قائمة انتظار {title} من {from} إلى {until}. سنراسلك عندما يتوفر وقت في هذه الأيام.',
  'mail.wait.page': 'افتح الصفحة أدناه لرؤية مكانك أو للخروج من القائمة. إن لم تطلب ذلك فاخرج منها هناك.',
  'mail.offer.subject': 'توفّر وقت: {title}',
  'mail.offer': 'توفّر وقت لـ {title}: {when}.',
  'mail.offer.keep': 'نحتفظ لك به حتى {until}. افتح الصفحة أدناه لحجزه أو للخروج من قائمة الانتظار. بعد ذلك ينتقل إلى الشخص التالي.',
  'mail.unfinished.subject': 'هل تكمل حجز {title}؟',
  'mail.unfinished': 'بدأت حجز {title} ولم تكمله. بياناتك ما زالت محفوظة: اختر وقتًا وسيتم الحجز.',
  'mail.unfinished.once': 'هذه هي الرسالة الوحيدة بشأنه.',
  'mail.unfinished.open': 'اختر وقتًا',
};
