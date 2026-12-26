'use strict';

const RECIPE_PREVIEW_OLD = 'this.model.isCollectedRecipe(t.id)?(this._cuisineGoodsInfo.templateId=t.templateId,this.recipeItem.info=this._cuisineGoodsInfo,this.recipeNameText.text=this._cuisineGoodsInfo.templateInfo.TemplateNameLang,this.recipeNameText.color=this._cuisineGoodsInfo.templateInfo.profileColor,this.recipeController.selectedIndex=2):this.recipeController.selectedIndex=1';
const RECIPE_PREVIEW_NEW = '(this._cuisineGoodsInfo.templateId=t.templateId,this.recipeItem.info=this._cuisineGoodsInfo,this.recipeNameText.text=this._cuisineGoodsInfo.templateInfo.TemplateNameLang,this.recipeNameText.color=this._cuisineGoodsInfo.templateInfo.profileColor,this.recipeController.selectedIndex=2)';

function patchArcaneFeastRecipePreview(source) {
  const bundle = String(source || '');
  const matches = bundle.split(RECIPE_PREVIEW_OLD).length - 1;
  if (matches !== 1) {
    throw new Error(`expected one Arcane Feast recipe preview gate, found ${matches}`);
  }
  return bundle.replace(RECIPE_PREVIEW_OLD, RECIPE_PREVIEW_NEW);
}

module.exports = { patchArcaneFeastRecipePreview };
