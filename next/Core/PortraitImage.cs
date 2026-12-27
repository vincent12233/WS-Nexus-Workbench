using System.Buffers.Binary;

namespace Nexus;

// The desktop decodes the image for display. Bound the encoded file and
// declared raster before storing it, without re-encoding the supplied bytes.
internal static class PortraitImage
{
    const int MaximumArea=4096*4096;
    static ArgumentException Invalid()=>new("请核对头像的格式、文件大小和像素尺寸。");

    internal static int Pixels(string url,int maxBytes)
    {
        int split=url.IndexOf(";base64,",StringComparison.Ordinal);
        if(split is <12 or >16 || !url.StartsWith("data:image/",StringComparison.Ordinal) ||
            url.Length-split-8>(maxBytes+2)/3*4)throw Invalid();
        byte[] data;
        try { data=Convert.FromBase64String(url[(split+8)..]); }
        catch(FormatException){throw Invalid();}
        if(data.Length>maxBytes)throw Invalid();
        return Pixels(data,url[5..split]);
    }

    internal static int TryPixels(string url)
    {
        try { return Pixels(url,4*1024*1024); }
        catch(ArgumentException){ return 0; } // A malformed historical image may be replaced.
    }

    static int Area(int width,int height)
    {
        if(width is <1 or >6144 || height is <1 or >6144 || width*height>MaximumArea)throw Invalid();
        return width*height;
    }

    static int Little24(ReadOnlySpan<byte> n)=>n[0]|n[1]<<8|n[2]<<16;

    internal static int Pixels(ReadOnlySpan<byte> data,string mime)
    {
        if(mime=="image/png" && data.Length>=57 &&
            data[..8].SequenceEqual(new byte[]{137,80,78,71,13,10,26,10}) &&
            BinaryPrimitives.ReadUInt32BigEndian(data[8..])==13 && data[12..].StartsWith("IHDR"u8) &&
            data[^8..].StartsWith("IEND"u8) && data[33..^12].IndexOf("IDAT"u8)>=0)
            return Area(BinaryPrimitives.ReadInt32BigEndian(data[16..]),BinaryPrimitives.ReadInt32BigEndian(data[20..]));
        if(mime=="image/gif" && data.Length>=26 && (data.StartsWith("GIF87a"u8)||data.StartsWith("GIF89a"u8)) &&
            data[^1]==0x3b && data[13..].Contains((byte)0x2c))
            return Area(BinaryPrimitives.ReadUInt16LittleEndian(data[6..]),BinaryPrimitives.ReadUInt16LittleEndian(data[8..]));
        if(mime=="image/webp" && data.Length>=26 && data.StartsWith("RIFF"u8) &&
            BinaryPrimitives.ReadUInt32LittleEndian(data[4..])==data.Length-8 && data[8..].StartsWith("WEBP"u8))
        {
            if(data.Length>=30 && data[12..].StartsWith("VP8X"u8))return Area(1+Little24(data[24..]),1+Little24(data[27..]));
            if(data[12..].StartsWith("VP8L"u8) && data[20]==0x2f)
            {
                int bits=BinaryPrimitives.ReadInt32LittleEndian(data[21..]);
                return Area(1+(bits&0x3fff),1+((bits>>14)&0x3fff));
            }
            if(data.Length>=30 && data[12..].StartsWith("VP8 "u8) && Little24(data[23..])==0x2a019d)
                return Area(BinaryPrimitives.ReadUInt16LittleEndian(data[26..])&0x3fff,
                    BinaryPrimitives.ReadUInt16LittleEndian(data[28..])&0x3fff);
        }
        if(mime=="image/jpeg" && data.Length>=16 && data[0]==0xff && data[1]==0xd8 && data[^2]==0xff && data[^1]==0xd9)
        {
            // Find SOF safely through EXIF/ICC and other length-prefixed segments.
            for(int i=2;i<data.Length-4;)
            {
                if(data[i]!=0xff)break;
                while(i<data.Length-4 && data[i]==0xff)i++;
                byte marker=data[i++];
                if(marker is 0xda or 0xd9)break;
                int size=BinaryPrimitives.ReadUInt16BigEndian(data[i..]);
                if(size<2 || size>data.Length-i)break;
                if(size>=8 && marker is >=0xc0 and <=0xcf and not (0xc4 or 0xc8 or 0xcc))
                    return Area(BinaryPrimitives.ReadUInt16BigEndian(data[(i+5)..]),BinaryPrimitives.ReadUInt16BigEndian(data[(i+3)..]));
                i+=size;
            }
        }
        throw Invalid();
    }
}
