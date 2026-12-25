export interface Credentials {
  username: string;
  password: string;
}

export const users: Record<'standard', Credentials> = {
  standard: {
    username: 'standard_user',
    password: 'secret_sauce',
  },
};
