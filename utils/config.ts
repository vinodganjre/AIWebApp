const DEFAULT_BASE_URL = 'https://www.saucedemo.com/';

export function getBaseUrl(): string {
  const baseUrl = process.env.BASE_URL ?? DEFAULT_BASE_URL;
  return baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
}
