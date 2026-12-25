/**
 * A template email's values without the empty ones. The platform reads an empty text as nothing and refuses the email for it,
 * a whole list's when one person has one; a value that is left out is filled with the template's `default`, or with nothing.
 */
export const filled = (values: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== ''));
