/* eslint-disable @typescript-eslint/no-namespace */
import 'express-session';

declare global {
  namespace Express {
    interface User {
      id: string;
      name: string;
      email?: string | null;
      avatar?: string | null;
      role?: string | null;
    }

    interface Request {
      user?: User;
      isAuthenticated(): boolean;
    }
  }
}

declare module 'express-session' {
  interface SessionData {
    user?: Express.User;
  }
}

export {};
