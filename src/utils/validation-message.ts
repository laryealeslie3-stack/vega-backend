// What a person can do about a value the server did not accept. The app shows this text as it is.

/** One entry of Fastify's `error.validation`, as fastify-type-provider-zod fills it */
interface Issue {
  instancePath?: string;
  keyword?: string;
  message?: string;
  params?: Record<string, unknown>;
}

/** zod's own texts ("Too small: expected string to have >=1 characters") are for developers; ours start differently */
const ZOD_TEXT = /^(Invalid|Too small|Too big|Unrecognized)\b/;

const LABELS: Record<string, string> = { pincode: 'ZIP code', line: 'address', categoryIds: 'category', areaIds: 'service area' };

/** `businessName` -> "business name", `serviceIds.0` -> "service" */
function labelOf(path: string) {
  const name = path.split('/').filter((part) => part && !/^\d+$/.test(part)).pop() ?? '';
  return LABELS[name] ?? name.replace(/Ids?$/, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ').toLowerCase();
}

export function validationMessage(issue: Issue): string {
  const { message = '', keyword, params = {} } = issue;
  if (message && !ZOD_TEXT.test(message)) return message;
  if (params.format === 'email') return 'Please enter a valid email address';

  const label = labelOf(issue.instancePath ?? '');
  if (!label) return 'Please check your entries';
  const Label = label[0].toUpperCase() + label.slice(1);
  const { origin, minimum, maximum, inclusive } = params;
  if (message.endsWith('received undefined') || (keyword === 'too_small' && origin === 'string' && minimum === 1)) return `Please enter the ${label}`;
  if (keyword === 'too_small') {
    if (origin === 'string') return `${Label} must have at least ${minimum} characters`;
    if (origin === 'array') return `Please choose at least ${minimum} ${label}`;
    if (origin === 'number') return `${Label} must be ${inclusive ? 'at least' : 'more than'} ${minimum}`;
  }
  if (keyword === 'too_big') {
    if (origin === 'string') return `${Label} can have at most ${maximum} characters`;
    if (origin === 'array') return `Please choose at most ${maximum} ${label}`;
    if (origin === 'number') return `${Label} must be ${inclusive ? 'at most' : 'less than'} ${maximum}`;
  }
  return `${Label} is not valid`;
}
