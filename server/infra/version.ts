// Release versions are bare MAJOR.MINOR.PATCH ("1.2.3": no "v", no prerelease suffix). Its
// tag is "v" + the version.
export const RELEASE_VERSION = /^\d+\.\d+\.\d+$/;

// False when either isn't a MAJOR.MINOR.PATCH version.
export const isNewer = (a: string, b: string): boolean =>
  RELEASE_VERSION.test(a) &&
  RELEASE_VERSION.test(b) &&
  a.localeCompare(b, 'en', { numeric: true }) > 0;
