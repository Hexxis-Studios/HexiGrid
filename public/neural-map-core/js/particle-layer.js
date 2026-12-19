// Canvas supplies subpixel antialiasing once per radius band. Composite every
// particle in depth order into a cropped layer, then apply the map's hull clip.
class ParticleLayer {
  constructor() {
    this.canvas=document.createElement('canvas');
    this.ctx=this.canvas.getContext('2d',{willReadFrequently:true});
    const tile=document.createElement('canvas');
    tile.width=tile.height=80;
    this.tile=tile.getContext('2d',{willReadFrequently:true});
    this.masks=[];
    this.colors=new Uint32Array(120*26*51);
  }
  coverage(band) {
    // The 80×80 mask holds 16×16 fractional offsets. Each 5×5 tile
    // covers a circle of radius at most 2, including antialiased edges.
    const ctx=this.tile, radius=Math.max(0.32,band/64);
    ctx.clearRect(0,0,80,80);
    for(let y=0;y<16;y++) for(let x=0;x<16;x++) {
      ctx.beginPath();
      ctx.arc(5*x+2+x/16,5*y+2+y/16,radius,0,Math.PI*2);
      ctx.fill();
    }
    // Most phone-size dots touch only a few of the 25 pixels. Store the
    // nonempty samples once per subpixel offset, preserving Canvas coverage.
    const pixels=ctx.getImageData(0,0,80,80).data;
    // The first 257 words delimit each tile. Each remaining word packs
    // a row, column and the original 8-bit alpha in that order.
    const mask=new Uint16Array(257+80*80);
    let end=257;
    for(let offset=0;offset<256;offset++) {
      mask[offset]=end;
      const tile=(offset>>4)*400+(offset&15)*5;
      for(let y=0;y<5;y++) for(let x=0;x<5;x++) {
        const alpha=pixels[(tile+y*80+x)*4+3];
        if(alpha) mask[end++]=(y<<11)|(x<<8)|alpha;
      }
    }
    mask[256]=end;
    return this.masks[band]=mask.slice(0,end);
  }
  rgb(h,s,l) {
    const key=(h*26+s)*51+l;
    if(this.colors[key]) return this.colors[key];
    const light=l/50, chroma=(1-Math.abs(2*light-1))*(s/25);
    const channel=offset=>{
      const k=(h/10+offset)%12;
      return Math.round(255*(light-0.5*chroma*Math.max(-1,Math.min(k-3,9-k,1))));
    };
    return this.colors[key]=(channel(0)<<16)|(channel(8)<<8)|channel(4);
  }
  begin(canvas,left,top,right,bottom) {
    this.left=Math.max(-5,Math.floor(left)-3);
    this.top=Math.max(-5,Math.floor(top)-3);
    this.right=Math.min(canvas.width+5,Math.ceil(right)+4);
    this.bottom=Math.min(canvas.height+5,Math.ceil(bottom)+4);
    const w=this.right-this.left, h=this.bottom-this.top;
    if(!(w>0 && h>0)) return false;
    // Leave a little room for motion but release large buffers after zooming out.
    const width=Math.ceil(w/64)*64, height=Math.ceil(h/64)*64;
    const shrink=this.image && this.image.width*this.image.height>Math.max(256*256,width*height*4);
    if(!this.image || shrink || w>this.canvas.width || h>this.canvas.height) {
      this.canvas.width=shrink ? width : Math.max(this.image?.width||0,width);
      this.canvas.height=shrink ? height : Math.max(this.image?.height||0,height);
      this.image=this.ctx.createImageData(this.canvas.width,this.canvas.height);
    } else this.image.data.fill(0);
    return true;
  }
  dot(x,y,radius,color,alpha) {
    const ix=Math.round((x-this.left)*16), iy=Math.round((y-this.top)*16);
    const w=this.image.width, data=this.image.data;
    const x0=(ix>>4)-2,y0=(iy>>4)-2;
    if(x0<0||y0<0||x0+5>w||y0+5>this.image.height) return;
    const band=Math.round(radius*64), mask=this.masks[band]||this.coverage(band);
    // Match Canvas2D's 8-bit premultiplied source-over rounding for a partially
    // covered pixel. Deferring quantization brightens many faint overlapping dots.
    const opacity=Math.round(alpha*255);
    const r=Math.round((color>>16)*opacity/255);
    const g=Math.round(((color>>8)&255)*opacity/255);
    const b=Math.round((color&255)*opacity/255);
    const offset=(iy&15)*16+(ix&15), dst=y0*w+x0;
    for(let i=mask[offset],end=mask[offset+1];i<end;i++) {
      const sample=mask[i], coverage=(sample&255)+1;
      const k=(dst+(sample>>11)*w+((sample>>8)&7))*4;
      const a=(opacity*coverage)>>8,remain=256-a;
      data[k]=((data[k]*remain)>>8)+((r*coverage)>>8);
      data[k+1]=((data[k+1]*remain)>>8)+((g*coverage)>>8);
      data[k+2]=((data[k+2]*remain)>>8)+((b*coverage)>>8);
      data[k+3]=((data[k+3]*remain)>>8)+a;
    }
  }
  draw(ctx) {
    const pixels=this.image.data;
    // ImageData accepts straight RGBA. Unpremultiply once after all overlaps.
    for(let i=0;i<pixels.length;i+=4) if(pixels[i+3]) {
      const scale=255/pixels[i+3];
      pixels[i]*=scale; pixels[i+1]*=scale; pixels[i+2]*=scale;
    }
    this.ctx.putImageData(this.image,0,0);
    ctx.drawImage(this.canvas,this.left,this.top);
  }
}
