import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { allowRegistration, clientIp } from "@/lib/rate-limit";

const EMAIL_PATTERN = /^\S+@\S+\.\S+$/;

// This does tell a stranger that an email is registered. Without a confirmation
// email there is no way around it: the same answer for both cases would only
// move the question to the next sign-in, and leave the owner without a hint.
const emailTaken = () =>
  NextResponse.json(
    { message: "An account with this email already exists. Sign in instead, or continue with Google." },
    { status: 409 }
  );

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const { email, password, name } = body;

    if (typeof email !== "string" || !EMAIL_PATTERN.test(email)) {
      return NextResponse.json(
        { message: "A valid email address is required" },
        { status: 400 }
      );
    }

    if (typeof password !== "string" || password.length < 8) {
      return NextResponse.json(
        { message: "Password must be at least 8 characters" },
        { status: 400 }
      );
    }

    if (!(await allowRegistration(clientIp(req.headers.get("x-forwarded-for"))))) {
      return NextResponse.json(
        { message: "Too many attempts. Please try again in an hour." },
        { status: 429 }
      );
    }

    const existingUser = await prisma.user.findUnique({
      where: { email },
    });

    if (existingUser) return emailTaken();

    // hash password
    const hashedPassword = await bcrypt.hash(password, 10);

    // store new user
    const newUser = await prisma.user.create({
      data: {
        email,
        name,
        password: hashedPassword,
      },
    });

    return NextResponse.json(
      { message: "User registered successfully", user: { id: newUser.id, email: newUser.email } },
      { status: 201 }
    );
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return emailTaken();
    }
    console.error("Registration Error:", error);
    return NextResponse.json(
      { message: "An error occurred during registration" },
      { status: 500 }
    );
  }
}