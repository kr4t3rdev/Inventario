import { describe, expect, it } from "vitest";
import { calcularRangoMensualSiguiente } from "./siguiente-periodo";

describe("calcularRangoMensualSiguiente", () => {
	it("calcula diciembre completo después de noviembre", () => {
		expect(calcularRangoMensualSiguiente("2026-11-30T23:59:59.999Z")).toEqual({
			fechaInicio: "2026-12-01",
			fechaFin: "2026-12-31",
		});
	});

	it("ajusta febrero según el año", () => {
		expect(calcularRangoMensualSiguiente("2028-01-31T23:59:59.999Z")).toEqual({
			fechaInicio: "2028-02-01",
			fechaFin: "2028-02-29",
		});
	});

	it("rechaza una fecha inválida", () => {
		expect(() => calcularRangoMensualSiguiente("invalid")).toThrow("La fecha de cierre no es válida");
	});

	it("rechaza un período anterior que termina antes del fin del mes", () => {
		expect(() => calcularRangoMensualSiguiente("2026-11-29T23:59:59.999Z"))
			.toThrow("El período aprobado debe terminar el último día del mes para abrir el siguiente");
	});
});
