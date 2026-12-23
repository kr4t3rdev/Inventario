"use client";

import { useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { meAction } from "@/features/auth/actions";

/**
 * @description Verifica la sesión Better Auth que llegó en cookies httpOnly.
 * @returns {JSX.Element} Vista de espera mientras se verifica la sesión.
 */
export function AuthCallbackClient() {
	const router = useRouter();
	const searchParams = useSearchParams();

	useEffect(() => {
		let isMounted = true;
		const error = searchParams.get("error");

		if (error) {
			router.replace(`/login?error=${encodeURIComponent(error)}`);
			return () => { isMounted = false; };
		}

		void meAction().then((result) => {
			if (!isMounted) return;
			if (result.success) {
				const role = result.data?.user?.role;
				router.replace(role === "admin" ? "/admin" : role === "salesAgent" ? "/sales-agent/referidos" : "/busy/dashboard");
			} else {
				router.replace("/login?error=callback_failed");
			}
		}).catch(() => {
			if (isMounted) router.replace("/login?error=callback_failed");
		});

		return () => { isMounted = false; };
	}, [searchParams, router]);

	return (
		<div className="flex items-center justify-center min-h-screen bg-gradient-to-br from-slate-900 to-slate-800">
			<div className="text-center">
				<div className="inline-block">
					<div className="animate-spin rounded-full h-12 w-12 border-b-2 border-white mb-4" />
				</div>
				<p className="text-white text-lg font-medium">Autenticando...</p>
				<p className="text-slate-400 text-sm mt-2">
					Redirigiendo en unos momentos...
				</p>
			</div>
		</div>
	);
}
