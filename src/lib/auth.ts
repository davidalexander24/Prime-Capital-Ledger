import { cache } from "react";
import { getServerSession, type NextAuthOptions, type Session } from "next-auth";
import type { Adapter, AdapterAccount } from "next-auth/adapters";
import CredentialsProvider from "next-auth/providers/credentials";
import GoogleProvider, { type GoogleProfile } from "next-auth/providers/google";
import { PrismaAdapter } from "@auth/prisma-adapter";
import bcrypt from "bcryptjs";
import prisma from "@/lib/prisma";
import { allowSignIn, clientIp } from "@/lib/rate-limit";

// Compared against when an email has no password, so that answer takes as long
// as a wrong password does.
const NO_PASSWORD_HASH = "$2b$10$4Pl5jxlRljC.lKTJBa3kHOwsEGjCB5fStYk/nonFIeMoTfRnP5OiK";

const prismaAdapter = PrismaAdapter(prisma) as Adapter;

// Registration never checks that the email belongs to the person typing it.
// Google does. So the first Google sign-in with an address takes over the
// account that has it: the data stays, everything that opened it before stops.
const adapter: Adapter = {
  ...prismaAdapter,

  async linkAccount(account: AdapterAccount) {
    const linked = await prisma.account.findFirst({
      where: { userId: account.userId, provider: account.provider },
    });
    if (linked) {
      throw new Error("This user already signs in with another Google account");
    }
    // The password goes first. If the next step fails, the owner signs in with
    // Google again; the other order could leave a stranger's password working.
    await prisma.user.update({ where: { id: account.userId }, data: { password: null } });
    return prismaAdapter.linkAccount!(account);
  },

  // next-auth uses this only to attach a new Google login to whoever is signed
  // in on this browser, without comparing emails. Someone signed in on another
  // person's address could add their own Google account and keep that way in.
  getUser: () => null,
};

// Sessions are JWTs, so nothing ends them on its own when a password is removed.
// Cached per render because the layout, the page and its actions all ask.
const canStillSignIn = cache(async (userId: string, provider: string, providerAccountId: string) => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { password: true, accounts: { select: { provider: true, providerAccountId: true } } },
  });
  if (!user) return false;
  if (provider === "credentials") return user.password !== null;
  return user.accounts.some((a) => a.provider === provider && a.providerAccountId === providerAccountId);
});

export const authOptions: NextAuthOptions = {
  adapter,
  providers: [
    GoogleProvider({
      clientId: process.env.GOOGLE_CLIENT_ID!,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
      // Safe only together with linkAccount above and the signIn callback below.
      allowDangerousEmailAccountLinking: true,
    }),
    CredentialsProvider({
      name: "Credentials",
      credentials: {
        email: { label: "Email", type: "email", placeholder: "you@example.com" },
        password: { label: "Password", type: "password" }
      },
      async authorize(credentials, req) {
        const { email, password } = credentials ?? {};
        if (typeof email !== "string" || typeof password !== "string") return null;

        if (!(await allowSignIn(email, clientIp(req.headers?.["x-forwarded-for"])))) {
          throw new Error("TooManyAttempts");
        }

        const user = await prisma.user.findUnique({ where: { email } });
        const isPasswordValid = await bcrypt.compare(password, user?.password ?? NO_PASSWORD_HASH);
        if (!user?.password || !isPasswordValid) return null;

        return {
          id: user.id,
          email: user.email,
          name: user.name,
        };
      }
    })
  ],
  session: {
    strategy: "jwt",
  },
  callbacks: {
    async signIn({ account, profile }) {
      if (account?.provider !== "google") return true;
      return (profile as GoogleProfile | undefined)?.email_verified === true;
    },
    async jwt({ token, user, account }) {
      if (user && account) {
        token.id = user.id;
        token.signedInWith = { provider: account.provider, providerAccountId: account.providerAccountId };
      }
      return token;
    },
    async session({ session, token }) {
      // next-auth reads an empty session as signed out.
      const signedOut = {} as Session;
      if (!token.id || !token.signedInWith) return signedOut;
      const { provider, providerAccountId } = token.signedInWith;
      try {
        if (!(await canStillSignIn(token.id, provider, providerAccountId))) return signedOut;
      } catch (error) {
        // Thrown further, this would make next-auth delete the cookie.
        console.error("Session not checked:", error);
        return signedOut;
      }
      session.user.id = token.id;
      return session;
    }
  },
  secret: process.env.NEXTAUTH_SECRET,
};

export async function getSessionUserId(): Promise<string | null> {
  const session = await getServerSession(authOptions);
  return session?.user?.id ?? null;
}
