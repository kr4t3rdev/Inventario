import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { prismaPlatform } from "@/lib/db/platform-prisma";
import bcrypt from "bcryptjs";
import { sendEmailVerificationLink } from "@/lib/email";
import { normalizeUserRole } from "@/lib/auth/roles";
import {
	signOnboardingToken,
	verifyOnboardingToken,
	validateCSRF,
} from "@/lib/auth/onboarding";
import { salesAgentPhoneSchema } from "@/features/sales-agent/phone";
import { getConfiguredPublicAppUrl } from "@/features/sales-agent/public-url";
import { checkRateLimit } from "@/lib/rate-limit";
import {
	getOnboardingToken,
	isOnboardingFlowOpen,
	ONBOARDING_TOKEN_COOKIE,
	onboardingCookieOptions,
} from "@/features/auth/services/onboarding-session";

function getVerificationAppUrl(request: NextRequest): string | null {
	const configuredUrl = getConfiguredPublicAppUrl();
	if (configuredUrl) return configuredUrl;
	if (process.env.NODE_ENV === "production") return null;

	return ["localhost", "127.0.0.1", "::1"].includes(request.nextUrl.hostname)
		? request.nextUrl.origin
		: null;
}

export async function register(request: NextRequest) {
	try {
		const ip = request.headers.get("x-forwarded-for") || "unknown";
		const path = "/api/auth/register";

		const csrf = validateCSRF(request.headers.get("x-request-id"), request);
		if (!csrf.valid) {
			return NextResponse.json({ error: csrf.error }, { status: 400 });
		}

		const rate = checkRateLimit(ip, path);
		if (!rate.allowed) {
			return NextResponse.json(
				{ error: "Demasiados intentos. Inténtalo de nuevo en unos segundos." },
				{ status: 429 },
			);
		}

		const { name, email: inputEmail, password, referralCode } = await request.json();
		const email = typeof inputEmail === "string" ? inputEmail.trim().toLowerCase() : "";

		if (!name || !email || !password) {
			return NextResponse.json(
				{ error: "Todos los campos son requeridos" },
				{ status: 400 },
			);
		}

		if (password.length < 6) {
			return NextResponse.json(
				{ error: "La contraseña debe tener al menos 6 caracteres" },
				{ status: 400 },
			);
		}

		const normalizedReferralCode =
			typeof referralCode === "string" && referralCode.trim().length > 0
				? referralCode.trim()
				: null;

		const existingUser = await prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" } } });

		if (existingUser) {
			return NextResponse.json(
				{ error: "El usuario ya existe" },
				{ status: 409 },
			);
		}

		if (normalizedReferralCode) {
			const [affiliateProfile, salesAgentProfile] = await Promise.all([
				prismaPlatform.affiliateProfile.findUnique({
					where: { referralCode: normalizedReferralCode },
					select: {
						affiliateProfileId: true,
						isEligible: true,
						status: true,
					},
				}),
				prismaPlatform.salesAgentProfile.findUnique({
					where: { referralCode: normalizedReferralCode },
					select: { salesAgentProfileId: true, status: true },
				}),
			]);
			const activeOwners = [
				affiliateProfile?.isEligible === true &&
					affiliateProfile.status === "active",
				salesAgentProfile?.status === "active",
			].filter(Boolean).length;

			if (activeOwners !== 1) {
				return NextResponse.json(
					{ error: "Código de referido inválido o inactivo" },
					{ status: 400 },
				);
			}
		}

		const hashedPassword = await bcrypt.hash(password, 12);

		const createdUser = await prisma.user.create({
			data: {
				name,
				email,
				password: hashedPassword,
				role: normalizeUserRole("user")!,
				isActive: false,
				onboardingStatus: "pending_email_verification",
				pendingReferralCode: normalizedReferralCode,
				emailVerifiedAt: null,
			},
		});

		const verificationToken = signOnboardingToken({
			userId: createdUser.userId,
			email,
			purpose: "email-verification",
		});

			const appUrl = getVerificationAppUrl(request);
			if (!appUrl) {
				console.error(
					`[REGISTER] No hay un origen público canónico configurado — usuario: ${createdUser.userId}`,
				);
				return NextResponse.json(
					{ error: "El servicio de verificación no está disponible" },
					{ status: 503 },
				);
			}
			const verificationUrl = `${appUrl}/verify-email?token=${encodeURIComponent(verificationToken)}`;

		const emailResult = await sendEmailVerificationLink(
			email,
			verificationUrl,
			name,
		);

		if (emailResult.success) {
			console.log(
				`[REGISTER] Email de verificación enviado — usuario: ${createdUser.userId}, email: ${email}, messageId: ${emailResult.messageId}`,
			);
			} else {
				console.error(
					`[REGISTER] Falló el envío del email de verificación — usuario: ${createdUser.userId}, email: ${email}`,
				);
			}

		const res = NextResponse.json({
			message:
				"Revisa tu correo para verificar la cuenta y continuar con el onboarding",
			success: true,
		});
		res.headers.set("X-RateLimit-Remaining", String(rate.remaining));
		return res;
	} catch (error) {
		console.error("Error en registro:", error);
		return NextResponse.json(
			{ error: "Error interno del servidor" },
			{ status: 500 },
		);
	}
}

export async function verifyEmail(request: NextRequest) {
	try {
		const ip = request.headers.get("x-forwarded-for") || "unknown";
		const path = "/api/auth/verify-email";

		const rate = checkRateLimit(ip, path);
		if (!rate.allowed) {
			return NextResponse.json(
				{ error: "Demasiados intentos. Inténtalo de nuevo en unos segundos." },
				{ status: 429 },
			);
		}

		const { token } = await request.json();

		if (!token) {
			return NextResponse.json({ error: "Token requerido" }, { status: 400 });
		}

		let payload;
		try {
			payload = verifyOnboardingToken(token);
		} catch {
			return NextResponse.json(
				{ error: "Token inválido o expirado" },
				{ status: 400 },
			);
		}

		if (payload.purpose !== "email-verification") {
			return NextResponse.json({ error: "Token inválido" }, { status: 400 });
		}

		const user = await prisma.user.findUnique({
			where: { userId: payload.userId },
			select: {
				userId: true,
				email: true,
				isActive: true,
				onboardingStatus: true,
			},
		});

		if (!user) {
			return NextResponse.json(
				{ error: "Usuario no encontrado" },
				{ status: 404 },
			);
		}

		const onboardingToken = signOnboardingToken(
			{ userId: user.userId, email: user.email, purpose: "onboarding" },
			"48h",
		);

		await prisma.user.update({
			where: { userId: user.userId },
			data: {
				emailVerifiedAt: new Date(),
				onboardingStatus: "selecting_user_type",
			},
		});

		const res = NextResponse.json({
			success: true,
			onboardingToken,
			user: {
				userId: user.userId,
				email: user.email,
				isActive: user.isActive,
				onboardingStatus: "selecting_user_type",
			},
		});
		res.cookies.set(ONBOARDING_TOKEN_COOKIE, onboardingToken, onboardingCookieOptions(onboardingToken));
		res.headers.set("X-RateLimit-Remaining", String(rate.remaining));
		return res;
	} catch (error) {
		console.error("Error verificando email:", error);
		return NextResponse.json(
			{ error: "No se pudo verificar el correo por un problema temporal" },
			{ status: 500 },
		);
	}
}

export async function onboardingMe(request: NextRequest) {
	try {
		const csrf = validateCSRF(request.headers.get("x-request-id"), request);
		if (!csrf.valid) {
			return NextResponse.json({ error: csrf.error }, { status: 400 });
		}

		const token = getOnboardingToken(request);
		if (!token) {
			return NextResponse.json({ error: "Token requerido" }, { status: 401 });
		}

		let payload;
		try {
			payload = verifyOnboardingToken(token, ["onboarding"]);
		} catch {
			return NextResponse.json(
				{ error: "Token inválido o expirado" },
				{ status: 401 },
			);
		}

		const user = await prisma.user.findUnique({
			where: { userId: payload.userId },
			select: {
				userId: true,
				name: true,
				email: true,
				role: true,
				isActive: true,
				onboardingType: true,
				onboardingStatus: true,
				emailVerifiedAt: true,
			},
		});

		if (!user) {
			return NextResponse.json(
				{ error: "Usuario no encontrado" },
				{ status: 404 },
			);
		}
		if (!isOnboardingFlowOpen(user.onboardingStatus)) {
			return NextResponse.json(
				{ error: "El usuario ya completó el proceso de onboarding" },
				{ status: 409 },
			);
		}

		const [tenants, activeMembershipCount, currencies] = await Promise.all([
			prisma.tenant.findMany({
				select: { tenantId: true, nombre: true, slug: true },
				orderBy: { nombre: "asc" },
			}),
			prismaPlatform.tenantMembership.count({
				where: { userId: payload.userId, isActive: true },
			}),
			prisma.moneda.findMany({
				where: { isActive: true },
				select: { codigo: true, nombre: true, simbolo: true },
				orderBy: { codigo: "asc" },
			}),
		]);

		return NextResponse.json({
			user,
			tenants,
			currencies,
			hasActiveMembership: activeMembershipCount > 0,
		});
	} catch (error) {
		console.error("Error obteniendo onboarding:", error);
		return NextResponse.json(
			{ error: "Error interno del servidor" },
			{ status: 500 },
		);
	}
}

export async function resendVerification(request: NextRequest) {
	try {
		const ip = request.headers.get("x-forwarded-for") || "unknown";
		const path = "/api/auth/onboarding/resend-verification";

		const csrf = validateCSRF(request.headers.get("x-request-id"), request);
		if (!csrf.valid) {
			return NextResponse.json({ error: csrf.error }, { status: 400 });
		}

		const rate = checkRateLimit(ip, path);
		if (!rate.allowed) {
			return NextResponse.json(
				{ error: "Demasiados intentos. Inténtalo de nuevo más tarde." },
				{ status: 429 },
			);
		}

		const { email } = await request.json();

		if (!email) {
			return NextResponse.json({ error: "Email requerido" }, { status: 400 });
		}

		const user = await prisma.user.findUnique({
			where: { email },
			select: { userId: true, name: true, email: true, onboardingStatus: true },
		});

		if (!user) {
			return NextResponse.json(
				{ error: "Usuario no encontrado" },
				{ status: 404 },
			);
		}

		if (user.onboardingStatus !== "pending_email_verification") {
			return NextResponse.json(
				{
					error:
						"El email ya fue verificado o el usuario no está en estado de verificación.",
				},
				{ status: 400 },
			);
		}

		const verificationToken = signOnboardingToken({
			userId: user.userId,
			email: user.email,
			purpose: "email-verification",
		});

			const appUrl = getVerificationAppUrl(request);
			if (!appUrl) {
				return NextResponse.json(
					{ error: "El servicio de verificación no está disponible" },
					{ status: 503 },
				);
			}
			const verificationUrl = `${appUrl}/verify-email?token=${encodeURIComponent(verificationToken)}`;

		await sendEmailVerificationLink(user.email, verificationUrl, user.name);

		const res = NextResponse.json({
			success: true,
			message: "Email de verificación reenviado.",
		});
		res.headers.set("X-RateLimit-Remaining", String(rate.remaining));
		return res;
	} catch (error) {
		console.error("Error reenviando verificación:", error);
		return NextResponse.json(
			{ error: "Error interno del servidor" },
			{ status: 500 },
		);
	}
}

export async function onboardingTenant(request: NextRequest) {
	try {
		const csrf = validateCSRF(request.headers.get("x-request-id"), request);
		if (!csrf.valid) {
			return NextResponse.json({ error: csrf.error }, { status: 400 });
		}

		const token = getOnboardingToken(request);
		if (!token) {
			return NextResponse.json({ error: "Token requerido" }, { status: 401 });
		}

		let payload;
		try {
			payload = verifyOnboardingToken(token, ["onboarding"]);
		} catch {
			return NextResponse.json(
				{ error: "Token inválido o expirado" },
				{ status: 401 },
			);
		}
		const { tenantId } = await request.json();

		if (!tenantId || typeof tenantId !== "string") {
			return NextResponse.json({ error: "Tenant inválido" }, { status: 400 });
		}

		const user = await prisma.user.findUnique({
			where: { userId: payload.userId },
			select: {
				userId: true,
				name: true,
				isActive: true,
				onboardingType: true,
				onboardingStatus: true,
			},
		});

		if (!user) {
			return NextResponse.json(
				{ error: "Usuario no encontrado" },
				{ status: 404 },
			);
		}
		if (
			user.isActive ||
			user.onboardingType !== "worker" ||
			user.onboardingStatus !== "selecting_tenant"
		) {
			return NextResponse.json(
				{ error: "El usuario ya avanzó en el proceso de onboarding" },
				{ status: 409 },
			);
		}

		const tenant = await prisma.tenant.findUnique({
			where: { tenantId },
			select: { tenantId: true },
		});

		if (!tenant) {
			return NextResponse.json(
				{ error: "Empresa no encontrada" },
				{ status: 404 },
			);
		}

		const result = await prismaPlatform.$transaction(async (transaction) => {
			const existingMembershipCount = await transaction.tenantMembership.count({
				where: { userId: payload.userId, isActive: true },
			});
			if (existingMembershipCount >= 1) return { kind: "requires-approval" as const };

			const claimedStep = await transaction.user.updateMany({
				where: {
					userId: payload.userId,
					isActive: false,
					onboardingType: "worker",
					onboardingStatus: "selecting_tenant",
				},
				data: { onboardingStatus: "awaiting_manager_approval" },
			});
			if (claimedStep.count === 0) return { kind: "stale-token" as const };

			const membership = await transaction.tenantMembership.upsert({
				where: { tenantId_userId: { tenantId, userId: payload.userId } },
				create: {
					tenantId,
					userId: payload.userId,
					tenantRole: "dependiente",
					isActive: false,
				},
				update: { isActive: false, tenantRole: "dependiente" },
			});
			return { kind: "created" as const, membership };
		});

		if (result.kind === "requires-approval") {
			return NextResponse.json(
				{
					error: "La multimembresía requiere aprobación del admin global",
					requiresAdminApproval: true,
				},
				{ status: 403 },
			);
		}
		if (result.kind === "stale-token") {
			return NextResponse.json(
				{ error: "El usuario ya avanzó en el proceso de onboarding" },
				{ status: 409 },
			);
		}
		const { membership } = result;

		const managers = await prismaPlatform.tenantMembership.findMany({
			where: { tenantId, isActive: true, tenantRole: "manager" },
			select: { userId: true },
		});

		const notificationPromises = managers.map((manager) =>
			prisma.notification.create({
				data: {
					userId: manager.userId,
					title: "Nuevo miembro esperando aprobación",
					message: `${user.name} solicita acceso a la empresa como dependiente. Revisa las solicitudes pendientes.`,
					link: "/busy/configuracion/usuarios",
					type: "info",
					prioridad: "media",
				},
			}),
		);

		await Promise.all(notificationPromises);

		return NextResponse.json({
			success: true,
			membershipId: membership.membershipId,
		});
	} catch (error) {
		console.error("Error asignando tenant al onboarding:", error);
		return NextResponse.json(
			{ error: "Error interno del servidor" },
			{ status: 500 },
		);
	}
}

export async function onboardingType(request: NextRequest) {
	try {
		const csrf = validateCSRF(request.headers.get("x-request-id"), request);
		if (!csrf.valid) {
			return NextResponse.json({ error: csrf.error }, { status: 400 });
		}

		const token = getOnboardingToken(request);
		if (!token) {
			return NextResponse.json({ error: "Token requerido" }, { status: 401 });
		}

		let payload;
		try {
			payload = verifyOnboardingToken(token, ["onboarding"]);
		} catch {
			return NextResponse.json(
				{ error: "Token inválido o expirado" },
				{ status: 401 },
			);
		}
		const { userType, phone } = await request.json();

		if (!["worker", "company", "salesAgent"].includes(userType)) {
			return NextResponse.json(
				{ error: "Tipo de usuario inválido" },
				{ status: 400 },
			);
		}

		if (userType === "salesAgent") {
			const parsedPhone = salesAgentPhoneSchema.safeParse(phone);
			if (!parsedPhone.success) {
				return NextResponse.json(
					{ error: parsedPhone.error.issues[0]?.message ?? "Teléfono inválido" },
					{ status: 400 },
				);
			}
			const normalizedPhone = parsedPhone.data;
			const onboardingStatus = "awaiting_sales_agent_approval";
			const accepted = await prismaPlatform.$transaction(async (transaction) => {
				const currentUser = await transaction.user.findUnique({
					where: { userId: payload.userId },
					select: { isActive: true, onboardingStatus: true },
				});
				if (
					!currentUser ||
					currentUser.isActive ||
					currentUser.onboardingStatus !== "selecting_user_type"
				) {
					return false;
				}

				const activeMemberships = await transaction.tenantMembership.count({
					where: { userId: payload.userId, isActive: true },
				});
				if (activeMemberships > 0) return false;

				const currentProfile = await transaction.salesAgentProfile.findUnique({
					where: { userId: payload.userId },
					select: { status: true },
				});
				if (currentProfile?.status === "active") return false;

				if (currentProfile) {
					const locked = await transaction.salesAgentProfile.updateMany({
						where: {
							userId: payload.userId,
							status: "pending_approval",
						},
						data: { phone: normalizedPhone },
					});
					if (locked.count === 0) return false;
				} else {
					await transaction.salesAgentProfile.create({
						data: {
							userId: payload.userId,
							referralCode: null,
							phone: normalizedPhone,
							status: "pending_approval",
						},
					});
				}

				await transaction.tenantMembership.deleteMany({
					where: { userId: payload.userId, isActive: false },
				});
				await transaction.user.update({
					where: { userId: payload.userId },
					data: { onboardingType: userType, onboardingStatus },
				});
				return true;
			});
			if (!accepted) {
				return NextResponse.json(
					{ error: "El perfil de Gestor de Ventas ya está activo" },
					{ status: 409 },
				);
			}

			return NextResponse.json({ success: true, onboardingStatus });
		}

		// La moneda principal no se solicita en el onboarding: el servidor la
		// asigna al crear la empresa (tenant-factory) desde la política contable.
		const onboardingStatus =
			userType === "worker" ? "selecting_tenant" : "awaiting_global_approval";

		const updated = await prisma.user.updateMany({
			where: {
				userId: payload.userId,
				isActive: false,
				onboardingStatus: "selecting_user_type",
			},
			data: {
				onboardingType: userType,
				onboardingStatus,
			},
		});
		if (updated.count === 0) {
			return NextResponse.json(
				{ error: "El usuario ya avanzó en el proceso de onboarding" },
				{ status: 409 },
			);
		}

		return NextResponse.json({ success: true, onboardingStatus });
	} catch (error) {
		console.error("Error actualizando tipo de onboarding:", error);
		return NextResponse.json(
			{ error: "Error interno del servidor" },
			{ status: 500 },
		);
	}
}
