export const hasFix = (fix: string | null): fix is string => fix !== null && fix.trim() !== '';
