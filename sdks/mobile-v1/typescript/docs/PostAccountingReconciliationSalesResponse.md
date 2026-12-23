
# PostAccountingReconciliationSalesResponse

Respuesta de POST /accounting/reconciliation/sales.

## Properties

Name | Type
------------ | -------------
`reconciliacionId` | string
`cuentaId` | string
`tipoPagoId` | string
`monto` | number
`moneda` | string
`tasaCambio` | number
`montoConvertido` | number
`fechaReconciliacion` | Date
`observaciones` | string
`montoCuenta` | number
`monedaCuenta` | string

## Example

```typescript
import type { PostAccountingReconciliationSalesResponse } from '@tcp/mobile-v1-sdk'

// TODO: Update the object below with actual values
const example = {
  "reconciliacionId": null,
  "cuentaId": null,
  "tipoPagoId": null,
  "monto": null,
  "moneda": null,
  "tasaCambio": null,
  "montoConvertido": null,
  "fechaReconciliacion": null,
  "observaciones": null,
  "montoCuenta": null,
  "monedaCuenta": null,
} satisfies PostAccountingReconciliationSalesResponse

console.log(example)

// Convert the instance to a JSON string
const exampleJSON: string = JSON.stringify(example)
console.log(exampleJSON)

// Parse the JSON string back to an object
const exampleParsed = JSON.parse(exampleJSON) as PostAccountingReconciliationSalesResponse
console.log(exampleParsed)
```

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


