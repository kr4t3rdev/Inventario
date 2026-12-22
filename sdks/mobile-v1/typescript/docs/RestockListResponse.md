
# RestockListResponse

Listado paginado de reposiciones.

## Properties

Name | Type
------------ | -------------
`items` | [Array&lt;RestockSummary&gt;](RestockSummary.md)
`pagination` | [Pagination](Pagination.md)

## Example

```typescript
import type { RestockListResponse } from '@tcp/mobile-v1-sdk'

// TODO: Update the object below with actual values
const example = {
  "items": null,
  "pagination": null,
} satisfies RestockListResponse

console.log(example)

// Convert the instance to a JSON string
const exampleJSON: string = JSON.stringify(example)
console.log(exampleJSON)

// Parse the JSON string back to an object
const exampleParsed = JSON.parse(exampleJSON) as RestockListResponse
console.log(exampleParsed)
```

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


