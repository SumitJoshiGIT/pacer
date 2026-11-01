import Link from "next/link";

export default function NotFound() {
  return (
    <main className="flex min-h-[60vh] flex-col items-center justify-center gap-3 p-8 text-center">
      <h1 className="text-xl font-semibold tracking-tight">Page not found</h1>
      <Link href="/" className="text-sm text-primary underline-offset-4 hover:underline">
        Back to home
      </Link>
    </main>
  );
}
