
# BankAdjustmentRequest


## Properties

Name | Type
------------ | -------------
`cuentaId` | string
`tipo` | string
`monto` | number
`moneda` | string
`descripcion` | string
`motivo` | string
`tasaCambio` | number
`fechaOperacion` | Date
`idempotencyKey` | string
`confirmarSaldoNegativo` | boolean

## Example

```typescript
import type { BankAdjustmentRequest } from '@tcp/mobile-v1-sdk'

// TODO: Update the object below with actual values
const example = {
  "cuentaId": null,
  "tipo": null,
  "monto": null,
  "moneda": null,
  "descripcion": null,
  "motivo": null,
  "tasaCambio": null,
  "fechaOperacion": null,
  "idempotencyKey": null,
  "confirmarSaldoNegativo": null,
} satisfies BankAdjustmentRequest

console.log(example)

// Convert the instance to a JSON string
const exampleJSON: string = JSON.stringify(example)
console.log(exampleJSON)

// Parse the JSON string back to an object
const exampleParsed = JSON.parse(exampleJSON) as BankAdjustmentRequest
console.log(exampleParsed)
```

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


