import UniverCore from '@univerjs/core/lib/cjs/index.js'
import UniverFacade from '@univerjs/core/lib/cjs/facade.js'
import UniverEngine from '@univerjs/engine-formula/lib/cjs/index.js'
import UniverSheets from '@univerjs/sheets/lib/cjs/index.js'
import UniverSheetsFormula from '@univerjs/sheets-formula/lib/cjs/index.js'
import '@univerjs/engine-formula/lib/cjs/facade.js'
import '@univerjs/sheets/lib/cjs/facade.js'
import '@univerjs/sheets-formula/lib/cjs/facade.js'
import type {} from '@univerjs/engine-formula/facade'
import type {} from '@univerjs/sheets/facade'
import type {} from '@univerjs/sheets-formula/facade'
import type { IWorkbookData } from '@univerjs/core'

export const calculate = async (data: IWorkbookData): Promise<IWorkbookData> => {
  const { Univer, LocaleType, LogLevel } = UniverCore
  const { FUniver } = UniverFacade
  const { UniverFormulaEnginePlugin } = UniverEngine
  const { UniverSheetsPlugin } = UniverSheets
  const { UniverSheetsFormulaPlugin, CalculationMode } = UniverSheetsFormula

  const univer = new Univer({ locale: LocaleType.ZH_CN, logLevel: LogLevel.ERROR })
  try {
    univer.registerPlugin(UniverFormulaEnginePlugin)
    univer.registerPlugin(UniverSheetsPlugin)
    univer.registerPlugin(UniverSheetsFormulaPlugin, {
      initialFormulaComputing: CalculationMode.NO_CALCULATION
    })
    const api = FUniver.newAPI(univer)
    const calculated = api.createWorkbook(data)
    const formula = api.getFormula()
    const applied = formula.onCalculationResultApplied(30_000)
    formula.executeCalculation()
    await applied
    return calculated.save()
  } finally {
    univer.dispose()
  }
}
