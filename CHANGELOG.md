# Changelog

## [1.4.1](https://github.com/internxt/payments-server/compare/v1.4.0...v1.4.1) (2026-12-22)


### Bug Fixes

* clear user cache after cancelling a plan ([45e0979](https://github.com/internxt/payments-server/commit/45e09793ec677198fc2f83ec70df63f6106bf873))
* clear user cache after cancelling a plan ([ab006aa](https://github.com/internxt/payments-server/commit/ab006aa4c13287532c5398be4ba68da4adf407a2))


### Code Refactoring

* pass user type to clearUserCache ([0194741](https://github.com/internxt/payments-server/commit/0194741f45a460c4058442feb059c625a01efd53))

## [1.4.0](https://github.com/internxt/payments-server/compare/v1.3.1...v1.4.0) (2026-12-16)


### Features

* block lifetime purchases during the annual commitment ([69516e4](https://github.com/internxt/payments-server/commit/69516e4469000e738ca59cd1e6c2d50de2b2af9a))
* change plans only once they are paid ([9c7442e](https://github.com/internxt/payments-server/commit/9c7442e8858a1c3f2fe9d0dea09662a936d5d48f))
* **products:** show preview catalog by header ([e9fb2a7](https://github.com/internxt/payments-server/commit/e9fb2a7b9fae90ec618101bf3cf902e679d097b2))
* **products:** show the preview catalog by header ([40bcc6a](https://github.com/internxt/payments-server/commit/40bcc6ae00c6cd5e36ac6f5b03e94bdcde0cbb34))


### Code Refactoring

* remove the dynamic config collection ([ecbec83](https://github.com/internxt/payments-server/commit/ecbec83e30ba5bb7c5c7675e01ad2118c24a3458))
* remove the dynamic config collection ([a5626fb](https://github.com/internxt/payments-server/commit/a5626fb80b43925c627741da40e53afec1c6af10))

## [1.3.1](https://github.com/internxt/payments-server/compare/v1.3.0...v1.3.1) (2026-12-14)


### Code Refactoring

* create the stripe client in one place ([5cca5b9](https://github.com/internxt/payments-server/commit/5cca5b9e1cd9b374fa48c40e4687dbd45521fe26))

## [1.3.0](https://github.com/internxt/payments-server/compare/v1.2.0...v1.3.0) (2026-12-11)


### Features

* report the real billing period of the user subscription ([ad49cbc](https://github.com/internxt/payments-server/commit/ad49cbc203ba36bdfbfa9cc5973f2d81d9e180d8))

## [1.2.0](https://github.com/internxt/payments-server/compare/v1.1.2...v1.2.0) (2026-12-09)


### Features

* show the final price of a plan with taxes ([af1dc31](https://github.com/internxt/payments-server/commit/af1dc31fb7a5c96c3b4f55bcee3a854fe501fc96))


### Bug Fixes

* **products:** apply coupons per price currency ([32dca00](https://github.com/internxt/payments-server/commit/32dca0038dcdb232108eb5548390c4d5d4fb0c2f))
* **products:** match coupon discounts to Stripe ([4e21fca](https://github.com/internxt/payments-server/commit/4e21fcae149a7be11b08b1ca942a125be18297fd))
* **products:** skip taxes without registration ([516ed4d](https://github.com/internxt/payments-server/commit/516ed4d6a46518f01e7c0290c11919f271a1f8af))
* **products:** use billing country for price taxes ([4bb68dc](https://github.com/internxt/payments-server/commit/4bb68dc00a85913652bb3ad1a4178860b2cb0335))

## [1.1.2](https://github.com/internxt/payments-server/compare/v1.1.1...v1.1.2) (2026-12-09)


### Code Refactoring

* apply user tier on paid invoices ([793fc58](https://github.com/internxt/payments-server/commit/793fc586721558061b4bfd47ab1dc9edd38ed181))

## [1.1.1](https://github.com/internxt/payments-server/compare/v1.1.0...v1.1.1) (2026-12-07)


### Bug Fixes

* typo in error ([d165aa7](https://github.com/internxt/payments-server/commit/d165aa7cc153f9ae459463a8d7dc7182940eea2e))
* typo in error ([5c686a9](https://github.com/internxt/payments-server/commit/5c686a9014550aeaa0d32aef5d979e1bed7c64d7))
* typo in error ([e1facad](https://github.com/internxt/payments-server/commit/e1facadf4f078d8dab2c5f28e33bf88c9ef9b6b2))


### Code Refactoring

* add apply user tier ([60aff6a](https://github.com/internxt/payments-server/commit/60aff6aae5383c8c6c2a3d600f5e8e701366e907))
* add comment to improve the higher tier selection ([c1e7904](https://github.com/internxt/payments-server/commit/c1e7904691e1af0bba5fe32c5a6542a43743b873))
* add comment to improve the higher tier selection ([71adba7](https://github.com/internxt/payments-server/commit/71adba7a61d238895ea1de5a9b7e13bcfbd2817d))
* apply the purchased plan first ([01959dd](https://github.com/internxt/payments-server/commit/01959dd756ea81cd9734ddd0d9eede75189db336))
* apply the purchased plan first ([88dc73e](https://github.com/internxt/payments-server/commit/88dc73eedd2bd8d675ba0f6db1c927cca5343a23))
* determine user tier from Stripe ([d19b9e4](https://github.com/internxt/payments-server/commit/d19b9e4e1eba898456d3dad1e1b40842d309809b))
* determine user tier from Stripe ([62b8a9b](https://github.com/internxt/payments-server/commit/62b8a9b523947b491c039aeb2f77c9d894f13d72))
* resolve the plan to apply per purchase ([bee2a52](https://github.com/internxt/payments-server/commit/bee2a52dbfa3787d3bbfd367256081942db21bb5))
* resolve the plan to apply per purchase ([aa6b2db](https://github.com/internxt/payments-server/commit/aa6b2db861538cf9e5f26e90ac0b643b6de091c5))

## [1.1.0](https://github.com/internxt/payments-server/compare/v1.0.4...v1.1.0) (2026-12-03)


### Features

* return plan name and tier of prices ([d414eec](https://github.com/internxt/payments-server/commit/d414eec0974df89117fc3f89d02a84781bb6c90d))
* return plan name and tier on prices and user plan ([fb16302](https://github.com/internxt/payments-server/commit/fb1630275343ba814a3373d5be95bcb7438d684b))
* return the user plan with its tier ([ee6be27](https://github.com/internxt/payments-server/commit/ee6be27c5bdace3e23c373d277620b363a341ec2))

## [1.0.4](https://github.com/internxt/payments-server/compare/v1.0.3...v1.0.4) (2026-11-25)


### Bug Fixes

* honour LOG_LEVEL in logger ([e93031c](https://github.com/internxt/payments-server/commit/e93031c08fb52e1734c8c3c09d7384309c0431cd))
* remove companyVatId from redact ([6b56b23](https://github.com/internxt/payments-server/commit/6b56b238cd5f58d2ec88049517ab6e40be8b6f91))


### Code Refactoring

* add request context to logger ([6e224cd](https://github.com/internxt/payments-server/commit/6e224cd093944290449a04e56541dc10cd941f96))

## [1.0.3](https://github.com/internxt/payments-server/compare/v1.0.2...v1.0.3) (2026-11-19)


### Code Refactoring

* inject Stripe adapter ([7b51a50](https://github.com/internxt/payments-server/commit/7b51a50b4e6fdafe167fcaf15a59b2b61f3e80fa))
* inject Stripe adapter ([9075e06](https://github.com/internxt/payments-server/commit/9075e06345331ba42f3d981d7e7453745dfbbe14))
* rename Stripe adapter ([31eb6f5](https://github.com/internxt/payments-server/commit/31eb6f5477d248fb322e8fdc9e419105061746c6))

## [1.0.2](https://github.com/internxt/payments-server/compare/v1.0.1...v1.0.2) (2026-11-19)


### Code Refactoring

* add loadConfig with environment flags ([a021365](https://github.com/internxt/payments-server/commit/a021365d3f13f7b5b5a9aee6cd50c3d0f712adce))
* pass config values by parameter ([d888c05](https://github.com/internxt/payments-server/commit/d888c05eea1089d7f088a41178e502a5ae66276e))
* remove config default export ([9621c89](https://github.com/internxt/payments-server/commit/9621c89ccaaa17924e78abc0c0114cc30dfc7c68))
* remove config default export ([fb860ae](https://github.com/internxt/payments-server/commit/fb860ae14a03bbb45174201ea56d08e342777e9b))

## [1.0.1](https://github.com/internxt/payments-server/compare/v1.0.0...v1.0.1) (2026-11-18)


### Bug Fixes

* import in test ([ace0fa1](https://github.com/internxt/payments-server/commit/ace0fa1bb0c503eddba39f337ffbcb584e138397))


### Code Refactoring

* build dependencies in one place ([a5581e9](https://github.com/internxt/payments-server/commit/a5581e9099df29e6629e57c04cf63a87bcd57b73))
* build dependencies in one place ([306e7ab](https://github.com/internxt/payments-server/commit/306e7ab68818e2be804e5437eb7dfc6f24cb0a00))
* check payment token in one place ([69de3bd](https://github.com/internxt/payments-server/commit/69de3bdfeaddf650bd29b85138bf4cfc3dadf24c))
* check payment token in one place ([0a32a32](https://github.com/internxt/payments-server/commit/0a32a3229d9ea77947dda7b2e75e585c04fee59d))
* drop unused captcha route flag ([581cd8d](https://github.com/internxt/payments-server/commit/581cd8dc9dfb176861b039d2c082ade192d42691))
* group route guards in one file ([51b7abf](https://github.com/internxt/payments-server/commit/51b7abfd5dc3128a7a76744877d34b6661b69fcd))
* inject dependencies into controllers ([0c7c71a](https://github.com/internxt/payments-server/commit/0c7c71abb203a2b87b5844c2e3c90443ea949ee0))
* inject dependencies into controllers ([48aba3b](https://github.com/internxt/payments-server/commit/48aba3ba0ae019533dd41163c6232e27a45e22ed))
* open Mongo inside buildDependencies ([c0e3e66](https://github.com/internxt/payments-server/commit/c0e3e66500040bd8cb91aec634a6aeb4113f0d3a))
* pass subscription metadata as is ([ba91a5a](https://github.com/internxt/payments-server/commit/ba91a5aa4f27eebd67c91f266412f152c99b025e))
* remove dead code ([3d30b67](https://github.com/internxt/payments-server/commit/3d30b674f72bc9ffb2a3829e3ed767b9c0ce7ab9))
* remove dead code ([616e5d6](https://github.com/internxt/payments-server/commit/616e5d67a7cd646d1ed057e762f5b6bbeb279255))
